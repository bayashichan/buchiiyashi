/**
 * 出展者紹介（/exhibitors/）に出す写真 ＝ 公開用の写し
 *
 * 申込時の写真は、Driveに「氏名.jpg」という名前で保存している。ファイルIDが分かると
 * ファイル名から氏名が分かるので、Driveの写真のURL（photoUrl）は公開側へ出せない。
 * そこで、写真の中身だけを、もとのファイルをたどれない名前でR2へ写し、
 * 出展者紹介には、その写しをこのWorkerから返すURL（/api/public/exhibitor-photo/…）だけを渡す。
 *
 * R2の公開URL（r2.dev）は使わない。2027年1月に確かめたとき、設定にある公開URLからは
 * どのファイルも読めなかった。Workerから返せば、バケットを公開にしなくて済む。
 *
 * - 写しの名前は、ファイルIDのハッシュ。名前からファイルIDは割り出せない。
 * - 写すのは、管理画面で設定した申込シートの、いま一覧に載っている出展者の写真だけ。
 * - 出展者が一覧から外れた（キャンセルなど）・写真を替えたときは、古い写しを消す。
 * - どこで失敗しても、出展者紹介そのものは出す（写真だけ出ない）。
 *
 * 流れ
 *   1. 公開用の一覧を作り直すとき（planExhibitorPhotos）
 *      所有アカウントの権限で申込の一覧を読み、写しがある出展者にはそのURLを付ける。
 *      まだ写していない写真は、順番待ち（D1）に入れる。
 *   2. 定期実行（copyQueuedExhibitorPhotos）
 *      順番待ちから少しずつ取り出し、縮めた写真をR2へ置く。
 *   3. 写真の入口（handleExhibitorPhoto）
 *      出展者紹介のページが、写しを1枚ずつ読む。写しの置き場所のほかは返さない。
 *
 * 順番待ちにはDriveのファイルIDが入る。R2には置かず、D1に置く。
 *
 * 無料プランの目安：写真は1枚読むごとにWorkerを1回呼ぶ（1日10万回まで）。
 * 見る人の端末が1年覚えるので、同じ人が2回目に見るときは呼ばない。
 */

import { readGasAsOwner } from './gas.js';

const PHOTO_PREFIX = 'exhibitor-photos/';
// 写しを返す入口。このあとに「シートごとの置き場所（16桁）/写しの名前（40桁）」が続く
export const PHOTO_ROUTE = '/api/public/exhibitor-photo/';
const PHOTO_PATH = /^\/api\/public\/exhibitor-photo\/([0-9a-f]{16})\/([0-9a-f]{40})$/;

// 1回の定期実行で写す枚数と、外部を呼んでよい回数。
// 無料プランは1回の実行で外部を呼べるのが50回までなので、余裕を残す。
const COPIES_PER_TICK = 12;
const FETCH_BUDGET_PER_TICK = 40;
// 1枚を写すのに外部を呼ぶ回数の最大（縮めた写真を2通り試す＋GASから受け取る）
const FETCHES_PER_PHOTO = 5;

// 取れない写真を、いつまでも取りに行かない。5回失敗したら、次に試すのは1日後。
const MAX_TRIES = 5;
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

// 縮めた写真は数十KB。縮められずにGASから受け取る分も、これより大きいものは載せない
// （大きな写真の変換で処理時間の上限を超えると、その回の定期実行ごと止まるため）
const MAX_PHOTO_BYTES = 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// 画面では1辺100〜150pxほどで出す。高精細な画面でもぼやけない大きさまで縮める。
const PHOTO_SIZE = 480;

// 一度に消す古い写しの数（読み違いがあっても、一度に全部は消えないようにする）
const MAX_DELETES_PER_REFRESH = 30;

const TABLE = `CREATE TABLE IF NOT EXISTS exhibitor_photo_queue (
    object_key TEXT PRIMARY KEY,
    sheet      TEXT NOT NULL,
    file_id    TEXT NOT NULL,
    tries      INTEGER NOT NULL DEFAULT 0,
    last_try   INTEGER NOT NULL DEFAULT 0,
    queued_at  INTEGER NOT NULL
)`;

const readyTables = new WeakSet();
async function ensureTable(db) {
    if (readyTables.has(db)) return;
    await db.prepare(TABLE).run();
    readyTables.add(db);
}

/** 写真のURL（シートの「プロフィール写真」）から、DriveのファイルIDを取り出す */
export function driveFileIdOf(photoUrl) {
    const text = String(photoUrl || '');
    const found = /lh3\.googleusercontent\.com\/d\/([A-Za-z0-9_-]{20,})/.exec(text)
        || /\/file\/d\/([A-Za-z0-9_-]{20,})/.exec(text)
        || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(text);
    return found ? found[1] : '';
}

async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** 申込シートごとの置き場所。開催回が替わっても、前の回の写しと混ざらない */
export async function photoSheetPrefix(spreadsheetId) {
    return `${PHOTO_PREFIX}${(await sha256Hex(`sheet:${spreadsheetId}`)).slice(0, 16)}/`;
}

/** 写しの名前。ファイルIDのハッシュなので、名前からファイルIDは割り出せない */
export async function photoObjectKey(prefix, fileId) {
    return `${prefix}${(await sha256Hex(`photo:${fileId}`)).slice(0, 40)}`;
}

async function listKeys(bucket, prefix) {
    const keys = new Set();
    let cursor;
    do {
        const page = await bucket.list({ prefix, limit: 1000, cursor });
        (page.objects || []).forEach(object => keys.add(object.key));
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
}

const NO_PHOTOS = { urlFor: () => null, settle: async () => {} };

/**
 * 公開用の一覧に付ける写真を決める。
 *
 * origin は、このWorkerが呼ばれたときのURLの先頭（https://….workers.dev）。
 *
 * 返すもの
 *   urlFor(exhibitor) : その出展者の写しを返すURL。まだ写していない・写真がないときは null
 *   settle()          : まだ写していない写真を順番待ちに入れ、要らなくなった写しを消す。
 *                       一覧を返したあと、裏で呼ぶ。
 */
export async function planExhibitorPhotos(env, spreadsheetId, origin) {
    if (!spreadsheetId || !env.R2_BUCKET || !/^https:\/\/[^/]+$/.test(origin || '')) return NO_PHOTOS;

    // 写真のURLは公開用の一覧には入っていない。所有アカウントの権限で、管理画面用の一覧から読む
    const data = await readGasAsOwner(env, { action: 'get_exhibitors', spreadsheetId });
    if (!data || !data.success || !Array.isArray(data.exhibitors)) return NO_PHOTOS;

    const prefix = await photoSheetPrefix(spreadsheetId);
    const wanted = new Map();   // 写しの名前 → DriveのファイルID
    const rows = new Map();     // 行 → { 出展名, 写しの名前 }
    await Promise.all(data.exhibitors.map(async row => {
        const fileId = driveFileIdOf(row && row.photoUrl);
        if (!fileId) return;
        const key = await photoObjectKey(prefix, fileId);
        wanted.set(key, fileId);
        rows.set(String(row.id), { name: String(row.exhibitorName || ''), key });
    }));

    const existing = await listKeys(env.R2_BUCKET, prefix);
    // 置き場所の名前（exhibitor-photos/…）を、入口のURL（/api/public/exhibitor-photo/…）に読み替える
    const base = `${origin}${PHOTO_ROUTE}`;

    return {
        urlFor(exhibitor) {
            const row = rows.get(String(exhibitor.id));
            // 2つの一覧は別々に読むので、そのあいだに行が動くと別の人を指してしまう。
            // 出展名まで同じときだけ付ける
            if (!row || row.name !== String(exhibitor.exhibitorName || '')) return null;
            return existing.has(row.key) ? `${base}${row.key.slice(PHOTO_PREFIX.length)}` : null;
        },

        async settle() {
            const missing = [...wanted].filter(([key]) => !existing.has(key));
            if (env.TICKETS_DB) await syncQueue(env.TICKETS_DB, prefix, missing);

            // 一覧から外れた出展者・替える前の写真の写しを消す。
            // 写真が1枚も読めなかったとき（GASが古い、シートが空）は、読み違いかもしれないので消さない
            if (wanted.size === 0) return;
            const orphans = [...existing].filter(key => !wanted.has(key)).slice(0, MAX_DELETES_PER_REFRESH);
            for (const key of orphans) await env.R2_BUCKET.delete(key);
        }
    };
}

// 順番待ちを、いま足りない写真に合わせる（足りない分を足し、要らなくなった分を外す）
async function syncQueue(db, sheet, missing) {
    await ensureTable(db);

    const { results } = await db.prepare('SELECT object_key FROM exhibitor_photo_queue WHERE sheet = ?')
        .bind(sheet).all();
    const queued = new Set(results.map(row => row.object_key));
    const needed = new Set(missing.map(([key]) => key));

    const add = missing.filter(([key]) => !queued.has(key));
    const drop = [...queued].filter(key => !needed.has(key));
    const statements = [];
    const now = Date.now();

    // D1は1つの文に付けられる値が100個まで
    for (let i = 0; i < add.length; i += 20) {
        const part = add.slice(i, i + 20);
        statements.push(db.prepare(
            'INSERT OR IGNORE INTO exhibitor_photo_queue (object_key, sheet, file_id, queued_at) VALUES '
            + part.map(() => '(?, ?, ?, ?)').join(', ')
        ).bind(...part.flatMap(([key, fileId]) => [key, sheet, fileId, now])));
    }
    for (let i = 0; i < drop.length; i += 50) {
        const part = drop.slice(i, i + 50);
        statements.push(db.prepare(
            `DELETE FROM exhibitor_photo_queue WHERE object_key IN (${part.map(() => '?').join(', ')})`
        ).bind(...part));
    }
    if (statements.length > 0) await db.batch(statements);
}

/**
 * 順番待ちの写真を、少しずつR2へ写す（定期実行から呼ぶ）。写せた枚数を返す。
 */
export async function copyQueuedExhibitorPhotos(env) {
    const db = env.TICKETS_DB;
    if (!db || !env.R2_BUCKET) return 0;
    await ensureTable(db);

    const now = Date.now();
    const { results } = await db.prepare(
        `SELECT object_key, file_id FROM exhibitor_photo_queue
         WHERE tries < ? OR last_try < ?
         ORDER BY tries, queued_at LIMIT ?`
    ).bind(MAX_TRIES, now - RETRY_AFTER_MS, COPIES_PER_TICK).all();

    const budget = { left: FETCH_BUDGET_PER_TICK };
    let copied = 0;
    for (const row of results) {
        if (budget.left < FETCHES_PER_PHOTO) break;

        // 試したことを先に書いておく。途中で実行が打ち切られても回数が残るので、
        // 同じ1枚で毎回止まり続けて、後ろの写真まで進まなくなることがない
        await db.prepare('UPDATE exhibitor_photo_queue SET tries = tries + 1, last_try = ? WHERE object_key = ?')
            .bind(now, row.object_key).run();

        let photo = null;
        try {
            photo = await fetchPhoto(env, row.file_id, budget);
        } catch (err) {
            // ファイルIDは記録に残さない（氏名をたどれるため）
            console.error('Exhibitor photo fetch failed:', err.message);
        }
        if (!photo) continue;

        await env.R2_BUCKET.put(row.object_key, photo.bytes, {
            httpMetadata: {
                contentType: photo.contentType,
                // 写真を替えるとファイルIDが変わり、写しの名前も変わる。同じ名前の中身は変わらない
                cacheControl: 'public, max-age=31536000, immutable'
            }
        });
        await db.prepare('DELETE FROM exhibitor_photo_queue WHERE object_key = ?').bind(row.object_key).run();
        copied++;
    }
    return copied;
}

// 写真を1枚受け取る。縮めたものを先に試し、だめなら所有アカウントの権限でGASから受け取る
async function fetchPhoto(env, fileId, budget) {
    // 申込時の写真はリンク共有で保存しているので、縮めた版をそのまま受け取れる（"-rj" はJPEGでの配信）
    const candidates = [
        `https://lh3.googleusercontent.com/d/${fileId}=s${PHOTO_SIZE}-rj`,
        `https://lh3.googleusercontent.com/d/${fileId}=s${PHOTO_SIZE}`
    ];
    for (const candidate of candidates) {
        budget.left--;
        try {
            const res = await fetch(candidate, {
                redirect: 'follow',
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BuchiiyashiBot/1.0)' }
            });
            if (!res.ok) continue;
            const photo = usablePhoto(
                new Uint8Array(await res.arrayBuffer()),
                (res.headers.get('Content-Type') || '').split(';')[0].trim()
            );
            if (photo) return photo;
        } catch (err) {
            // 次の取り方を試す
        }
    }

    // リンク共有になっていない写真（事務局が後から入れたものなど）。こちらは縮められない
    budget.left -= 3;
    const data = await readGasAsOwner(env, { action: 'get_image_jpeg', fileId });
    if (!data || !data.success || !data.base64) return null;
    // base64は元の約4/3倍の長さ。大きすぎるものは、バイト列に直す前に断る
    if (data.base64.length > MAX_PHOTO_BYTES * 4 / 3 + 4) return null;
    return usablePhoto(base64ToBytes(data.base64), 'image/jpeg');
}

function usablePhoto(bytes, contentType) {
    if (!PHOTO_TYPES.includes(contentType)) return null;
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) return null;
    return { bytes, contentType };
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * 写しを1枚返す（出展者紹介のページが <img> で読む）。
 *
 * 返すのは、写しの置き場所（exhibitor-photos/）にある画像だけ。
 * URLの形を決めた桁数の16進数に限っているので、バケットのほかのファイルは名前を指定できない。
 */
export async function handleExhibitorPhoto(request, env, url) {
    const notFound = () => new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });

    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const found = PHOTO_PATH.exec(url.pathname);
    if (!found || !env.R2_BUCKET) return notFound();

    const object = await env.R2_BUCKET.get(`${PHOTO_PREFIX}${found[1]}/${found[2]}`);
    if (!object) return notFound();

    const contentType = (object.httpMetadata && object.httpMetadata.contentType) || '';
    if (!PHOTO_TYPES.includes(contentType)) return notFound();

    const headers = {
        'Content-Type': contentType,
        // 写真を替えると写しの名前も変わる。同じURLの中身は変わらないので、端末に長く覚えてもらう
        // （2回目からはWorkerを呼ばない）
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*'
    };
    if (object.size !== undefined) headers['Content-Length'] = String(object.size);
    return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}

/**
 * 定期実行で写真を写してよい回か。
 * SNSの予約投稿などが外部を呼んだ回は、呼べる回数の上限を分け合うことになるので見送る。
 */
export function isQuietTick(settled) {
    return settled.every(result => {
        if (result.status !== 'fulfilled') return false;
        const value = result.value;
        if (typeof value === 'number') return value === 0;
        if (value && typeof value === 'object') return Object.values(value).every(count => !count);
        return !value;
    });
}
