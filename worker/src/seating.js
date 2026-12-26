/**
 * ぶち癒しフェスタ 座席配置
 *
 * 管理画面の「座席配置」（admin/seats/）と、AI（MCP）の両方が使う保存先。
 * 画面と並べ方の計算は別アプリ（bayashichan/smart-booth-allocator）が持ち、ここは
 *   - 配置データの保存（開催回ごとに1つ。管理画面とAIが同じものを編集する）
 *   - 「申込データ」との受け渡し（GASへの中継）
 * だけを受け持つ。
 *
 * 設計の要点:
 *  - 保存先はD1。R2の画像用バケットは公開URLが付いているため、配置データは置かない。
 *  - 管理画面とAIが同時に編集しうるので、保存には「どの版をもとに直したか」を必ず付けさせ、
 *    ほかの変更が先に入っていれば断る（黙って上書きしない）。
 *  - 上書きする前の版を履歴に残し、AIの変更もあとから戻せるようにする。
 *  - AIには管理パスワードを渡さず、座席配置だけに使える接続キーを発行する。
 *    キーでできるのは配置の読み書きまで。スプレッドシートへの書き込みは管理者だけが行う。
 */

const HISTORY_LIMIT = 60;
// 管理画面は手を止めるたびに自動保存する。全部残すと履歴が埋まるので、
// 同じ人が続けて直している間は、この間隔でだけ残す（AIの変更は毎回残す）。
const HISTORY_INTERVAL_MS = 10 * 60 * 1000;
// D1は1行2MBまで。日本語は1文字3バイトになるので、文字数ではこの辺りが上限
const MAX_LAYOUT_CHARS = 600_000;
const MAX_BOOTHS = 1000;
const CONFIG_CACHE_MS = 60 * 1000;

const TABLES = [
    `CREATE TABLE IF NOT EXISTS seat_layouts (
        event_id   TEXT PRIMARY KEY,
        version    INTEGER NOT NULL,
        layout     TEXT NOT NULL,
        placed     INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        note       TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS seat_layout_history (
        event_id   TEXT NOT NULL,
        version    INTEGER NOT NULL,
        layout     TEXT NOT NULL,
        placed     INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        note       TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (event_id, version)
    )`,
    // 接続キーは1つだけ。発行し直すと前のものは使えなくなる。元の値は残さずハッシュだけ持つ
    `CREATE TABLE IF NOT EXISTS seat_access_key (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        key_hash     TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        last_used_at TEXT
    )`
];

/** 利用者に理由をそのまま見せてよいエラー */
class SeatingError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

let tablesReady = new WeakSet();

/**
 * 表が無ければ作る。
 * 手作業で流す運用だと、コードが先に出て画面が動かない事故になるため（tickets.js の ensureSchema と同じ考え方）。
 */
async function database(env) {
    const db = env.TICKETS_DB;
    if (!db) throw new Error('TICKETS_DB が未設定です。wrangler.toml のD1バインディングを確認してください');
    if (!tablesReady.has(db)) {
        await db.batch(TABLES.map(sql => db.prepare(sql)));
        tablesReady.add(db);
    }
    return db;
}

// ============================================================
// 入口
// ============================================================

/**
 * /api/seats/* の処理。
 *
 * deps:
 *   isAdmin        管理パスワードの認証を通っているか
 *   loadConfig     config.json を読む
 *   callGas        GASへ、所有アカウントのトークンを添えて中継する
 */
export async function handleSeatingAPI(request, env, corsHeaders, url, deps) {
    const reply = (data, status = 200) => new Response(JSON.stringify(data), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });

    try {
        const db = await database(env);
        const role = deps.isAdmin ? 'admin' : await verifyAccessKey(db, request);
        if (!role) return reply({ error: 'Unauthorized', code: 'unauthorized' }, 401);

        const route = `${request.method} ${url.pathname.replace('/api/seats', '')}`;
        const body = request.method === 'POST' ? await readJson(request) : {};
        const adminOnly = () => {
            if (role !== 'admin') throw new SeatingError(403, 'admin_only', 'この操作は管理画面からだけ行えます');
        };

        switch (route) {
            // 配置の読み込み。known に手元の版を付けると、変わっていないときは中身を省く（定期確認用）
            case 'GET /state':
                return reply(await getState(db, await currentEvent(deps), url.searchParams.get('known')));

            case 'POST /layout':
                return reply(await saveLayout(db, await currentEvent(deps), role, body));

            case 'GET /applicants':
                return reply({ applicants: await loadApplicants(deps, await currentEvent(deps)) });

            case 'GET /history':
                return reply({ history: await listHistory(db, await currentEvent(deps)) });

            case 'POST /restore':
                return reply(await restoreVersion(db, await currentEvent(deps), role, body));

            // ---- ここから管理者だけ ----
            case 'GET /sheet-plan': {
                adminOnly();
                const event = await currentEvent(deps);
                const state = await getState(db, event);
                if (!state.layout) throw new SeatingError(400, 'no_layout', 'まだ配置が保存されていません');
                return reply(planSeatNumbers(state.layout, await loadApplicants(deps, event)));
            }
            case 'POST /sheet-write': {
                adminOnly();
                const event = await currentEvent(deps);
                return reply(await deps.callGas({
                    action: 'write_seat_numbers',
                    spreadsheetId: event.id,
                    entries: checkSeatEntries(body.entries)
                }));
            }
            case 'GET /key':
                adminOnly();
                return reply(await getKeyStatus(db));
            case 'POST /key':
                adminOnly();
                return reply(await issueKey(db));
            case 'POST /key/revoke':
                adminOnly();
                await db.prepare('DELETE FROM seat_access_key').run();
                return reply({ issued: false });

            default:
                return reply({ error: 'Not found' }, 404);
        }
    } catch (error) {
        if (error instanceof SeatingError) {
            return reply({ error: error.message, code: error.code, ...error.extra }, error.status);
        }
        console.error('Seating API error:', error);
        return reply({ error: error?.message || '座席配置の処理に失敗しました' }, 500);
    }
}

async function readJson(request) {
    const text = await request.text();
    if (!text) return {};
    try {
        return JSON.parse(text) || {};
    } catch {
        throw new SeatingError(400, 'bad_request', '送信内容を読み取れませんでした');
    }
}

// ============================================================
// 開催回
// ============================================================

let eventCache = { at: 0, event: null };

/** いま受け付けている開催回。配置は「今回のスプレッドシート」ごとに分けて持つ */
async function currentEvent(deps) {
    // 画面が開いている間は定期的に呼ばれるので、GitHubへ毎回は取りに行かない
    if (eventCache.event && Date.now() - eventCache.at < CONFIG_CACHE_MS) return eventCache.event;

    const config = await deps.loadConfig();
    const id = String(config.currentSpreadsheetId || '').trim();
    if (!id) {
        throw new SeatingError(400, 'no_event', '今回のスプレッドシートが設定されていません。管理画面の「基本設定」を確認してください');
    }
    eventCache = { at: Date.now(), event: { id, name: String(config.eventName || '') } };
    return eventCache.event;
}

/** テスト用 */
export function resetSeatingCache() {
    eventCache = { at: 0, event: null };
    tablesReady = new WeakSet();
}

// ============================================================
// 配置の保存
// ============================================================

async function getState(db, event, known) {
    const row = await db.prepare('SELECT * FROM seat_layouts WHERE event_id = ?').bind(event.id).first();
    const base = { eventId: event.id, eventName: event.name };
    if (!row) return { ...base, version: 0, layout: null };

    const meta = {
        ...base, version: row.version, updatedAt: row.updated_at, updatedBy: row.updated_by, note: row.note
    };
    if (known !== null && known !== undefined && Number(known) === row.version) return { ...meta, unchanged: true };
    return { ...meta, layout: JSON.parse(row.layout) };
}

function checkLayout(layout) {
    if (!layout || typeof layout !== 'object' || !Array.isArray(layout.booths)) {
        throw new SeatingError(400, 'bad_layout', '座席配置のデータではありません');
    }
    if (layout.booths.length > MAX_BOOTHS) {
        throw new SeatingError(400, 'bad_layout', `席が多すぎます（上限 ${MAX_BOOTHS}）`);
    }
    const text = JSON.stringify(layout);
    if (text.length > MAX_LAYOUT_CHARS) {
        throw new SeatingError(413, 'too_large', '配置データが大きすぎて保存できません');
    }
    return text;
}

const isSeated = b => !!b && !b.isEmptySlot && b.isPlaced !== false;

async function saveLayout(db, event, role, body) {
    const text = checkLayout(body.layout);
    // 開いている間に「今回のスプレッドシート」が切り替わったとき、前回の配置を今回分へ書かないため
    if (body.eventId && body.eventId !== event.id) {
        throw new SeatingError(409, 'event_changed', '開催回が切り替わっています。画面を開き直してください');
    }
    const baseVersion = Number(body.baseVersion);
    if (!Number.isInteger(baseVersion) || baseVersion < 0) {
        throw new SeatingError(400, 'bad_request', 'baseVersion が必要です');
    }

    const now = new Date().toISOString();
    const by = role === 'admin' ? 'admin' : 'ai';
    const note = String(body.note || '').slice(0, 300);
    const placed = body.layout.booths.filter(isSeated).length;

    if (baseVersion === 0) {
        const inserted = await db.prepare(
            `INSERT INTO seat_layouts (event_id, version, layout, placed, updated_at, updated_by, note)
             VALUES (?, 1, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING`
        ).bind(event.id, text, placed, now, by, note).run();
        if (!inserted.meta.changes) throw await conflict(db, event);
        return { version: 1, updatedAt: now, updatedBy: by };
    }

    const [, , updated] = await db.batch([
        // 上書きする前の版を残す。版が進んでいれば WHERE に当たらず、何も起きない
        db.prepare(
            `INSERT OR IGNORE INTO seat_layout_history (event_id, version, layout, placed, updated_at, updated_by, note)
             SELECT event_id, version, layout, placed, updated_at, updated_by, note FROM seat_layouts
             WHERE event_id = ?1 AND version = ?2 AND (
                 updated_by <> ?3 OR ?3 = 'ai' OR note <> ''
                 OR NOT EXISTS (SELECT 1 FROM seat_layout_history WHERE event_id = ?1 AND updated_at > ?4)
             )`
        ).bind(event.id, baseVersion, by, new Date(Date.now() - HISTORY_INTERVAL_MS).toISOString()),
        db.prepare(
            `DELETE FROM seat_layout_history WHERE event_id = ?1 AND version NOT IN (
                 SELECT version FROM seat_layout_history WHERE event_id = ?1 ORDER BY version DESC LIMIT ?2
             )`
        ).bind(event.id, HISTORY_LIMIT),
        db.prepare(
            `UPDATE seat_layouts SET version = version + 1, layout = ?, placed = ?, updated_at = ?, updated_by = ?, note = ?
             WHERE event_id = ? AND version = ?`
        ).bind(text, placed, now, by, note, event.id, baseVersion)
    ]);
    if (!updated.meta.changes) throw await conflict(db, event);
    return { version: baseVersion + 1, updatedAt: now, updatedBy: by };
}

async function conflict(db, event) {
    const row = await db.prepare('SELECT version, updated_at, updated_by, note FROM seat_layouts WHERE event_id = ?')
        .bind(event.id).first();
    return new SeatingError(409, 'conflict', 'ほかの変更が先に保存されています', {
        version: row?.version ?? 0, updatedAt: row?.updated_at, updatedBy: row?.updated_by, note: row?.note
    });
}

async function listHistory(db, event) {
    const { results } = await db.prepare(
        `SELECT version, placed, updated_at, updated_by, note FROM seat_layout_history
         WHERE event_id = ? ORDER BY version DESC`
    ).bind(event.id).all();
    return results.map(r => ({
        version: r.version, placed: r.placed, updatedAt: r.updated_at, updatedBy: r.updated_by, note: r.note
    }));
}

/** 履歴の版に戻す。戻す前の状態も履歴に残るので、戻したことも取り消せる */
async function restoreVersion(db, event, role, body) {
    const row = await db.prepare('SELECT layout FROM seat_layout_history WHERE event_id = ? AND version = ?')
        .bind(event.id, Number(body.version)).first();
    if (!row) throw new SeatingError(404, 'not_found', 'その版は履歴に残っていません');
    const layout = JSON.parse(row.layout);
    const saved = await saveLayout(db, event, role, {
        layout, baseVersion: body.baseVersion, note: `版 ${Number(body.version)} に戻す`
    });
    return { ...saved, layout };
}

// ============================================================
// 「申込データ」との受け渡し
// ============================================================

async function loadApplicants(deps, event) {
    const result = await deps.callGas({ action: 'get_seating_applicants', spreadsheetId: event.id });
    return result.applicants || [];
}

/** 「Ａ-01」「a－01」「A 01」を同じ番号として比べる */
const seatKey = value => String(value || '').normalize('NFKC').replace(/[‐‑–—ー−_]/g, '-').replace(/\s/g, '').toLowerCase();

/**
 * 配置とシートを見比べ、「座席番号」列をどう直すかを出す（まだ書き込まない）。
 *
 *   changes    書き込む行。from はシートのいまの値、to は配置の番号
 *   unplaced   まだ席が決まっていない人。シートの番号はそのまま残す
 *   leftover   配置にはいるが、申込データにいない人（キャンセルなど）
 *   duplicates 同じ番号の席が2つ以上ある。直すまで書き込ませない
 *
 * 席の決まっていない人の番号を一律に消すことはしない（手で入れた番号を失わせないため）。
 * ただし、その番号を別の人に割り当てたときだけは、2人が同じ番号になるので空欄に戻す。
 */
export function planSeatNumbers(layout, applicants) {
    const seated = layout.booths.filter(b => isSeated(b) && b.applicantKey);
    const byKey = new Map(applicants.map(a => [a.key, a]));

    const numbers = new Map();
    layout.booths.filter(isSeated).forEach(b => {
        const k = seatKey(b.seatNumber);
        if (k) numbers.set(k, [...(numbers.get(k) || []), b]);
    });

    const changes = [];
    let same = 0;
    const leftover = [];
    const unnumbered = [];
    for (const b of seated) {
        const applicant = byKey.get(b.applicantKey);
        const to = String(b.seatNumber || '').trim();
        if (!applicant) leftover.push({ exhibitorName: b.name, seatNumber: to });
        else if (!to) unnumbered.push(applicant.exhibitorName);
        else if (applicant.seatNumber === to) same++;
        else changes.push({ key: applicant.key, exhibitorName: applicant.exhibitorName, from: applicant.seatNumber, to });
    }

    const seatedKeys = new Set(seated.map(b => b.applicantKey));
    const unplaced = [];
    for (const a of applicants) {
        if (seatedKeys.has(a.key)) continue;
        const taken = a.seatNumber && numbers.has(seatKey(a.seatNumber));
        if (taken) changes.push({ key: a.key, exhibitorName: a.exhibitorName, from: a.seatNumber, to: '' });
        unplaced.push({ exhibitorName: a.exhibitorName, seatNumber: taken ? '' : a.seatNumber });
    }

    const duplicates = [...numbers.values()].filter(list => list.length > 1)
        .map(list => ({ seatNumber: list[0].seatNumber, names: list.map(b => b.name) }));

    changes.sort((x, y) => x.to.localeCompare(y.to, 'ja', { numeric: true }));
    return { changes, same, unplaced, unnumbered, leftover, duplicates };
}

function checkSeatEntries(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new SeatingError(400, 'bad_request', '書き込む座席番号がありません');
    }
    return entries.map(e => {
        const seatNumber = String(e?.to ?? '').trim();
        // A列に「キャンセル」と入ると、その人は出展者から外れてしまう。先頭が = などの値は数式になる
        if (seatNumber.length > 20 || /キャンセル|^[=+@-]|[\r\n\t]/.test(seatNumber)) {
            throw new SeatingError(400, 'bad_seat_number', `座席番号「${seatNumber}」は使えません。番号を直してください`);
        }
        return {
            key: String(e?.key || ''), seatNumber,
            expected: String(e?.from ?? ''), exhibitorName: String(e?.exhibitorName || '')
        };
    });
}

// ============================================================
// AI用の接続キー
// ============================================================

async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** 接続キーが正しければ 'ai'、違えば null */
async function verifyAccessKey(db, request) {
    const header = request.headers.get('Authorization') || '';
    if (!header.startsWith('Bearer ')) return null;
    // 十分に長い乱数のハッシュどうしの比較なので、比較にかかる時間から元の値は推測できない
    const hash = await sha256Hex(header.slice(7).trim());
    const row = await db.prepare('SELECT last_used_at FROM seat_access_key WHERE key_hash = ?').bind(hash).first();
    if (!row) return null;

    const now = Date.now();
    if (!row.last_used_at || now - Date.parse(row.last_used_at) > 60 * 1000) {
        await db.prepare('UPDATE seat_access_key SET last_used_at = ? WHERE key_hash = ?')
            .bind(new Date(now).toISOString(), hash).run();
    }
    return 'ai';
}

async function getKeyStatus(db) {
    const row = await db.prepare('SELECT created_at, last_used_at FROM seat_access_key').first();
    return row ? { issued: true, createdAt: row.created_at, lastUsedAt: row.last_used_at } : { issued: false };
}

/** 新しいキーを発行する。値を返すのはこの1回だけ */
async function issueKey(db) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = 'seat_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const createdAt = new Date().toISOString();
    await db.prepare('INSERT OR REPLACE INTO seat_access_key (id, key_hash, created_at, last_used_at) VALUES (1, ?, ?, NULL)')
        .bind(await sha256Hex(key), createdAt).run();
    return { issued: true, key, createdAt, lastUsedAt: null };
}
