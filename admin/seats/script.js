/**
 * 座席配置
 *
 * 図面の編集画面は別アプリ（bayashichan/smart-booth-allocator）で、このページの iframe に開く。
 * 管理パスワードはこのページだけが持ち、iframe には渡さない。iframe からは postMessage で
 * 「読む・保存する」だけを受け付け、このページが代わりに Worker のAPI（/api/seats/）を呼ぶ。
 *
 * 認証はほかの管理画面と同じ。sessionStorage のトークンを共有する。
 */

const API_BASE = 'https://buchiiyashi-festa-form.wakaossan2001.workers.dev';
const GENERATOR_ORIGIN = 'https://smart-booth-allocator.vercel.app';
const FRAME_TIMEOUT_MS = 25 * 1000;

const $ = id => document.getElementById(id);
const frame = $('frame');

let authToken = sessionStorage.getItem('adminToken');

class ApiError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

/** 要素を作る。文字は必ず文字として入れる（出展名などにHTMLが混ざっていても実行されない） */
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
    return node;
}
const message = (kind, text) => el('p', { className: `msg ${kind}` }, text);
const formatDate = iso => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ============================================================
// API
// ============================================================

async function api(path, body) {
    let response;
    try {
        response = await fetch(`${API_BASE}/api/seats${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store'
        });
    } catch {
        throw new ApiError(0, 'network', '通信に失敗しました。ネットワークを確かめてください');
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
        // 図面の未保存の変更を失わせないよう、読み込み直さずにログイン画面を重ねる
        askLogin('ログインの期限が切れました。もう一度ログインしてください');
        throw new ApiError(401, 'unauthorized', 'ログインし直してください');
    }
    if (!response.ok) throw new ApiError(response.status, data.code || '', data.error || `通信に失敗しました（${response.status}）`);
    return data;
}

// ============================================================
// ログイン
// ============================================================

function askLogin(text = '') {
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    $('loginError').textContent = text;
    $('loginScreen').classList.remove('hidden');
    $('passwordInput').focus();
}

$('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const button = $('loginBtn');
    button.disabled = true;
    $('loginError').textContent = '';
    try {
        // btoa は日本語などを受け付けず例外になる。その場合もパスワード違いとして扱う
        let token = '';
        try { token = btoa($('passwordInput').value); } catch { /* 下で 401 になる */ }
        const response = await fetch(`${API_BASE}/api/admin/config`, { headers: { Authorization: `Bearer ${token}` } });
        if (response.status === 401) {
            $('loginError').textContent = 'パスワードが正しくありません';
            return;
        }
        if (!response.ok) throw new Error();
        authToken = token;
        sessionStorage.setItem('adminToken', token);
        $('passwordInput').value = '';
        showMain();
    } catch {
        $('loginError').textContent = '通信に失敗しました。ネットワークを確かめてください';
    } finally {
        button.disabled = false;
    }
});

function showMain() {
    $('loginScreen').classList.add('hidden');
    $('mainScreen').classList.remove('hidden');
    if (frame.src) return;
    frame.src = `${GENERATOR_ORIGIN}/?host=admin`;
    setTimeout(() => { if (!frameReady) $('frameNotice').classList.remove('hidden'); }, FRAME_TIMEOUT_MS);
}

/** 図面の変更を保存し終えてから、このページを離れる。保存できなければ図面側が確認を出す */
async function leave(go) {
    await flush().catch(() => {});
    go();
}
$('backLink').addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    leave(() => { location.href = $('backLink').href; });
});
$('logoutBtn').addEventListener('click', () => leave(() => {
    sessionStorage.removeItem('adminToken');
    location.reload();
}));

// ============================================================
// 図面（iframe）との受け渡し
// ============================================================

let frameReady = false;
let flushSeq = 0;
const flushing = new Map();

/** 図面から頼めること。ここに無いもの（シートへの書き込み・キーの発行など）は受け付けない */
const FRAME_METHODS = {
    getState: ({ known }) => api(`/state?known=${Number(known)}`),
    saveLayout: ({ layout, baseVersion, eventId }) => api('/layout', { layout, baseVersion, eventId }),
    getApplicants: () => api('/applicants')
};

const post = data => frame.contentWindow.postMessage(data, GENERATOR_ORIGIN);

window.addEventListener('message', async e => {
    if (e.origin !== GENERATOR_ORIGIN || e.source !== frame.contentWindow) return;
    const m = e.data || {};

    if (m.type === 'seats:ready') {
        frameReady = true;
        $('frameNotice').classList.add('hidden');
        post({ type: 'seats:hello' });
    } else if (m.type === 'seats:flushed') {
        flushing.get(m.id)?.(m);
    } else if (m.type === 'seats:call' && Object.hasOwn(FRAME_METHODS, m.method)) {
        try {
            post({ type: 'seats:result', id: m.id, ok: true, data: await FRAME_METHODS[m.method](m.params || {}) });
        } catch (error) {
            post({ type: 'seats:result', id: m.id, ok: false, error: { code: error.code, message: error.message } });
        }
    }
});

/** 図面の未保存の変更を、いま保存させる */
function flush() {
    if (!frameReady) return Promise.reject(new Error('座席配置の画面をまだ読み込めていません'));
    return new Promise((resolve, reject) => {
        const id = ++flushSeq;
        const finish = result => {
            clearTimeout(timer);
            flushing.delete(id);
            if (result.ok) resolve(); else reject(new Error(result.message));
        };
        const timer = setTimeout(() => finish({ ok: false, message: '図面の保存に時間がかかっています。少し待ってからやり直してください' }), 20 * 1000);
        flushing.set(id, finish);
        post({ type: 'seats:flush', id });
    });
}

// ============================================================
// 座席番号をシートへ反映
// ============================================================

const sheetBody = $('sheetBody');
const sheetWriteBtn = $('sheetWriteBtn');
let sheetPlan = null;

const names = list => list.map(x => (typeof x === 'string' ? x : [x.seatNumber, x.exhibitorName].filter(Boolean).join(' '))).join('、');

function renderPlan(plan) {
    const blocked = plan.duplicates.length > 0;
    const rows = plan.changes.map(c => el('tr', {},
        el('td', {}, c.exhibitorName),
        el('td', { className: 'num' }, c.from || '（空欄）'),
        el('td', { className: 'num to' }, c.to || '（空欄に戻す）')
    ));
    sheetBody.replaceChildren(...[
        blocked && message('err', `同じ席番号が2つ以上あります: ${plan.duplicates.map(d => `${d.seatNumber}（${d.names.join('、')}）`).join('、')}。図面で番号を直してから、もう一度開いてください。`),
        el('p', {}, plan.changes.length
            ? `「申込データ」の座席番号を${plan.changes.length}件書き換えます。すでに同じ番号の${plan.same}件はそのままです。`
            : `書き換えるものはありません。${plan.same}件が配置と同じ番号です。`),
        rows.length > 0 && el('div', { className: 'table-wrap' }, el('table', {},
            el('thead', {}, el('tr', {}, el('th', {}, '出展名'), el('th', {}, 'いまの番号'), el('th', {}, '新しい番号'))),
            el('tbody', {}, ...rows)
        )),
        plan.unplaced.length > 0 && message('warn', `席の決まっていない人が${plan.unplaced.length}人います: ${names(plan.unplaced)}`),
        plan.unnumbered.length > 0 && message('warn', `席はありますが番号がありません: ${names(plan.unnumbered)}`),
        plan.leftover.length > 0 && message('warn', `配置にいますが、申込データにいません（キャンセルなど）: ${names(plan.leftover)}`)
    ].filter(Boolean));
    sheetWriteBtn.textContent = plan.changes.length ? `${plan.changes.length}件を書き込む` : '書き込む';
    sheetWriteBtn.disabled = blocked || !plan.changes.length;
}

$('sheetBtn').addEventListener('click', async () => {
    sheetPlan = null;
    sheetWriteBtn.disabled = true;
    sheetWriteBtn.textContent = '書き込む';
    sheetBody.replaceChildren(el('p', { className: 'sub' }, '図面を保存して、シートと見比べています…'));
    $('sheetDialog').showModal();
    try {
        await flush();
        sheetPlan = await api('/sheet-plan');
        renderPlan(sheetPlan);
    } catch (error) {
        sheetBody.replaceChildren(message('err', error.message));
    }
});

sheetWriteBtn.addEventListener('click', async () => {
    const entries = sheetPlan.changes;
    sheetWriteBtn.disabled = true;
    sheetWriteBtn.textContent = '書き込んでいます…';
    try {
        const result = await api('/sheet-write', { entries });
        const skipped = result.skipped || [];
        sheetBody.replaceChildren(...[
            message('ok', `${result.written}件の座席番号を書き込みました。`),
            skipped.length > 0 && message('warn', `書き込まなかった人が${skipped.length}人います: ${skipped.map(s => `${s.exhibitorName}（${s.reason}）`).join('、')}`)
        ].filter(Boolean));
        sheetWriteBtn.textContent = '書き込みました';
    } catch (error) {
        sheetBody.prepend(message('err', `書き込めませんでした。${error.message}`));
        sheetBody.scrollTop = 0;
        sheetWriteBtn.disabled = false;
        sheetWriteBtn.textContent = 'もう一度書き込む';
    }
});

// ============================================================
// 履歴
// ============================================================

const historyBody = $('historyBody');

async function openHistory() {
    historyBody.replaceChildren(el('p', { className: 'sub' }, '読み込んでいます…'));
    if (!$('historyDialog').open) $('historyDialog').showModal();
    try {
        const { history } = await api('/history');
        if (!history.length) {
            historyBody.replaceChildren(el('p', { className: 'sub' }, 'まだ履歴はありません。'));
            return;
        }
        historyBody.replaceChildren(el('div', { className: 'table-wrap' }, el('table', {},
            el('thead', {}, el('tr', {}, ...['日時', '変えた人', '席の決まった人', '内容', ''].map(t => el('th', {}, t)))),
            el('tbody', {}, ...history.map(h => el('tr', {},
                el('td', { className: 'num' }, formatDate(h.updatedAt)),
                el('td', { className: 'num' }, h.updatedBy === 'ai' ? 'AI' : '管理画面'),
                el('td', { className: 'num' }, `${h.placed}人`),
                el('td', {}, h.note || '画面で編集'),
                el('td', {}, el('button', { className: 'btn btn-secondary btn-sm', onclick: e => restore(h, e.currentTarget) }, 'この版に戻す'))
            )))
        )));
    } catch (error) {
        historyBody.replaceChildren(message('err', error.message));
    }
}
$('historyBtn').addEventListener('click', openHistory);

async function restore(item, button) {
    if (!confirm(`${formatDate(item.updatedAt)} の配置に戻します。よろしいですか？\n（いまの配置も履歴に残ります）`)) return;
    button.disabled = true;
    try {
        // 書きかけの変更も履歴に残してから戻す
        await flush();
        const { version } = await api('/state');
        await api('/restore', { version: item.version, baseVersion: version });
        post({ type: 'seats:reload' });
        $('historyDialog').close();
    } catch (error) {
        historyBody.prepend(message('err', `戻せませんでした。${error.message}`));
        button.disabled = false;
    }
}

// ============================================================
// AI連携
// ============================================================

function renderKey(status) {
    $('aiStatus').textContent = !status.issued ? 'いまは連携していません。'
        : `連携中（${formatDate(status.createdAt)} に発行、${status.lastUsedAt ? `最後に使われたのは ${formatDate(status.lastUsedAt)}` : 'まだ使われていません'}）`;
    $('aiIssueBtn').textContent = status.issued ? '接続URLを発行し直す' : '接続URLを発行';
    $('aiIssueBtn').dataset.issued = status.issued ? '1' : '';
    $('aiRevokeBtn').classList.toggle('hidden', !status.issued);
    $('aiIssued').classList.toggle('hidden', !status.key);
    $('aiUrl').value = status.key ? `${GENERATOR_ORIGIN}/api/mcp/${status.key}` : '';
}

async function keyAction(path, body) {
    const buttons = [$('aiIssueBtn'), $('aiRevokeBtn')];
    buttons.forEach(b => { b.disabled = true; });
    $('aiMessage').replaceChildren();
    try {
        renderKey(await api(path, body));
    } catch (error) {
        $('aiMessage').replaceChildren(message('err', error.message));
    } finally {
        buttons.forEach(b => { b.disabled = false; });
    }
}

$('aiBtn').addEventListener('click', () => {
    $('aiStatus').textContent = '確かめています…';
    $('aiIssued').classList.add('hidden');
    $('aiUrl').value = '';
    $('aiDialog').showModal();
    keyAction('/key');
});
$('aiIssueBtn').addEventListener('click', () => {
    if ($('aiIssueBtn').dataset.issued && !confirm('発行し直すと、いまの接続URLは使えなくなります。よろしいですか？')) return;
    keyAction('/key', {});
});
$('aiRevokeBtn').addEventListener('click', () => {
    if (confirm('AIからこの座席配置を使えなくします。よろしいですか？')) keyAction('/key/revoke', {});
});
$('aiCopyBtn').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText($('aiUrl').value);
        $('aiMessage').replaceChildren(message('ok', '接続URLをコピーしました。'));
    } catch {
        $('aiUrl').select();
        $('aiMessage').replaceChildren(message('warn', 'コピーできませんでした。選択されたURLを手でコピーしてください。'));
    }
});

document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

// ============================================================

if (authToken) showMain(); else askLogin();
