/**
 * 出展者の個人情報の守り（GAS: gas/code.gs、Worker: worker/src/index.js・google-token.js）。
 *
 * 実行: node --test worker/test/personal-data.test.mjs
 *
 * GASのURLは公開リポジトリに載っていて、誰でも直接呼べる。管理画面のパスワードは通らないので、
 * 氏名・連絡先を返す操作や、それが載ったメールを送る操作は、GASの側で本人確認をする。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../src/index.js';
import { loadGoogleToken, saveGoogleToken, deleteGoogleToken } from '../src/google-token.js';

// ============================================================
// GAS
// ============================================================

const SOURCE = fs.readFileSync(new URL('../../gas/code.gs', import.meta.url), 'utf8');
const BOOTH = '内側半テーブル（標準1名）';
const ROW = {
    '座席番号': 'A-01', '申込日時': '2026/11/01 10:00:00', '氏名': '山田花子', 'フリガナ': 'ヤマダハナコ',
    'メールアドレス': 'hanako@example.com', '電話番号': '09012345678', '郵便番号': '1000001', '住所': '東京都千代田区1-1',
    '出展名': '癒しの花', '出展メニュー': 'アロマ', '自己紹介': 'よろしくお願いします', '出展ブース': BOOTH,
    '出展カテゴリ': 'ボディケア・美容',
    'プロフィール写真': 'https://lh3.googleusercontent.com/d/PHOTO-ID'
};
// 出展名・メニューなどは内容確認ページに出しているもの。それ以外が外へ出たら失敗にする。
// 申込時の写真は「氏名.jpg」という名前なので、ファイルIDも氏名と同じ扱いにする
const SECRETS = ['山田花子', 'ヤマダハナコ', 'hanako@example.com', '09012345678', '1000001', '東京都千代田区', 'PHOTO-ID'];
const assertNoSecrets = (text, where) =>
    SECRETS.forEach(s => assert.ok(!text.includes(s), `${where} の応答に「${s}」が含まれています`));

function loadGas() {
    const values = [Object.keys(ROW), Object.values(ROW)];
    const sheet = {
        getLastRow: () => values.length,
        getLastColumn: () => values[0].length,
        getDataRange: () => ({ getValues: () => values, getDisplayValues: () => values }),
        getRange: (row, col, rows = 1, cols = 1) => ({
            getValues: () => values.slice(row - 1, row - 1 + rows).map(r => r.slice(col - 1, col - 1 + cols))
        })
    };
    const cache = new Map();
    const mails = [];
    // 申込時の写真が入ったDrive。触られたら driveCalls に残す
    const driveCalls = [];
    const iterate = items => ({ hasNext: () => items.length > 0, next: () => items.shift() });
    const photo = {
        getId: () => 'PHOTO-ID', getName: () => '山田花子.jpg', getMimeType: () => 'image/jpeg',
        getBlob: () => ({ getContentType: () => 'image/jpeg', getBytes: () => [1] })
    };
    const folder = {
        getId: () => 'folder', getName: () => '第7回', getLastUpdated: () => new Date(0),
        getFiles: () => iterate([photo]), getFolders: () => iterate([folder]),
        getSharingAccess: () => 'PRIVATE', setSharing: () => driveCalls.push('setSharing')
    };
    const context = vm.createContext({
        console: { log() {}, error() {}, warn() {} },
        SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet, getSheets: () => [sheet] }) },
        DriveApp: {
            Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' }, Permission: { VIEW: 'VIEW' },
            getFolderById: () => { driveCalls.push('getFolderById'); return folder; },
            getFileById: () => { driveCalls.push('getFileById'); return photo; }
        },
        Utilities: { base64Encode: () => 'BASE64' },
        MailApp: { getRemainingDailyQuota: () => 100 },
        CacheService: {
            getScriptCache: () => ({
                get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k)
            })
        },
        ScriptApp: { getScriptId: () => 'script' },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: text => ({ text, setMimeType() { return this; } })
        },
        UrlFetchApp: {
            fetch: (url, options = {}) => {
                const ok = options.headers?.Authorization === 'Bearer owner';
                return { getResponseCode: () => (ok ? 200 : 401), getContentText: () => '{}' };
            }
        }
    });
    vm.runInContext(SOURCE, context, { filename: 'code.gs' });
    context.sendConfirmationEmail = (data, _, recipient) => mails.push({ to: recipient, phone: data.phoneNumber });
    context.sendAuthEmail = (to, code) => mails.push({ to, code });
    context.searchRepeater = () => ({ found: true, list: [{ phone: ROW['電話番号'] }] });

    const post = body => context.doPost({ postData: { type: 'application/json', contents: JSON.stringify(body) }, parameter: {} }).text;
    const get = parameter => context.doGet({ parameter }).text;
    return { get, post, mails, cache, driveCalls };
}

test('URLを直接開いても、出展者一覧に氏名・メールアドレスは入らない', () => {
    const text = loadGas().get({ action: 'get_exhibitors', spreadsheetId: 'sheet' });
    assertNoSecrets(text, 'GET get_exhibitors');
    const [exhibitor] = JSON.parse(text).exhibitors;
    // 内容確認ページに要る項目は、これまでどおり返す
    assert.equal(exhibitor.id, 1);
    assert.equal(exhibitor.exhibitorName, '癒しの花');
    assert.equal(exhibitor.menuName, 'アロマ');
    assert.equal(exhibitor.seatNumber, 'A-01');
    assert.equal(exhibitor.submittedAt, undefined);
    // 出展者紹介でカテゴリごとに絞るための項目（申込フォームで選ぶ4種類のどれか）
    assert.equal(exhibitor.category, 'ボディケア・美容');
    // 返す項目は、決めたものだけ。項目を足すときは、出展者本人以外に見えてよいかを確かめてから、ここも直す
    assert.deepEqual(Object.keys(exhibitor).sort(), [
        'advanceReservation', 'category', 'exhibitorName', 'id', 'menuName', 'seatNumber',
        'selfIntro', 'shortPR', 'snsLinks', 'specialtyGenres'
    ]);
});

test('氏名・メールアドレス入りの一覧は、所有者のトークンがあるときだけ返す', () => {
    const { post } = loadGas();
    for (const accessToken of [undefined, '', 'somebody-else']) {
        const text = post({ action: 'get_exhibitors', spreadsheetId: 'sheet', accessToken });
        assert.equal(JSON.parse(text).success, false);
        assertNoSecrets(text, 'POST get_exhibitors');
    }
    const ok = JSON.parse(post({ action: 'get_exhibitors', spreadsheetId: 'sheet', accessToken: 'owner' }));
    assert.equal(ok.exhibitors[0].email, 'hanako@example.com');
    assert.equal(ok.exhibitors[0].name, '山田花子');
    assert.equal(ok.parallelImages, true);
});

test('確認メールを好きな宛先へ送らせることは、所有者にしかできない', () => {
    const { post, mails } = loadGas();
    const request = { action: 'resend_confirmation_email', spreadsheetId: 'sheet', rowIds: [1], testEmail: 'attacker@example.com' };
    for (const accessToken of [undefined, 'somebody-else']) {
        const text = post({ ...request, accessToken });
        assert.equal(JSON.parse(text).success, false);
        assertNoSecrets(text, 'POST resend_confirmation_email');
    }
    assert.deepEqual(mails, []);

    const ok = JSON.parse(post({ ...request, testEmail: 'owner@example.com', accessToken: 'owner' }));
    assert.equal(ok.succeeded, 1);
    assert.equal(mails[0].to, 'owner@example.com');
});

test('Driveの中身は、所有者のトークンがあるときだけ返す。断るときはDriveに触らない', () => {
    const { get, post, driveCalls } = loadGas();
    const requests = [
        { action: 'get_folder_images', folderId: 'folder', nocache: '1' },
        { action: 'list_image_folders' },
        { action: 'get_image_jpeg', fileId: 'PHOTO-ID' }
    ];
    for (const request of requests) {
        assert.ok(JSON.parse(get(request)).error, `GET ${request.action}`);
        for (const accessToken of [undefined, '', 'somebody-else']) {
            assert.equal(JSON.parse(post({ ...request, accessToken })).success, false, `POST ${request.action}`);
        }
    }
    assert.deepEqual(driveCalls, []);

    const [images, folders, jpeg] = requests.map(r => JSON.parse(post({ ...r, accessToken: 'owner' })));
    assert.deepEqual(images.images, { '山田花子': 'PHOTO-ID' });
    assert.equal(folders.folders[0].name, '第7回');
    assert.equal(jpeg.base64, 'BASE64');
});

test('トークンなしで呼べる操作は、どれも個人情報を返さずメールも送らない', () => {
    const actions = [...new Set([...SOURCE.matchAll(/(?:action === |case )'([a-z_]+)'/g)].map(m => m[1]))]
        // 認証コードの2つは、下のテストで本人確認の流れごと確かめる
        .filter(a => !['send_auth_code', 'verify_auth_code'].includes(a));
    assert.ok(actions.includes('get_waitlist') && actions.includes('generate_batch_images'), '操作の一覧を読み取れていません');
    const args = { spreadsheetId: 'sheet', folderId: 'folder', fileId: 'x', rowIds: [1], exhibitorIds: [1], emails: ['x@example.com'], testEmail: 'x@example.com', templateId: 't', imageType: 'intro' };
    for (const action of actions) {
        const { get, post, mails } = loadGas();
        assertNoSecrets(get({ action, ...args }), `GET ${action}`);
        assertNoSecrets(post({ action, ...args }), `POST ${action}`);
        assert.deepEqual(mails, [], `${action} がメールを送りました`);
    }
});

test('認証コードは総当たりできない。正しく入れた人はこれまでどおり読み込める', () => {
    const { get, mails } = loadGas();
    const who = { name: '山田花子', email: 'hanako@example.com' };
    const verify = (code, email = who.email) => JSON.parse(get({ action: 'verify_auth_code', ...who, email, code }));

    get({ action: 'send_auth_code', ...who });
    assert.equal(verify('xxxx').success, false);
    assert.equal(verify(mails[0].code).success, true);

    // 成功したら数え直す。続けて10回間違えると、正しいコードでも受け付けない
    get({ action: 'send_auth_code', ...who });
    for (let i = 0; i < 10; i++) assert.match(verify('xxxx').error, /正しくない/);
    assert.match(verify(mails[1].code).error, /1時間ほど/);
    // 大文字にして数え直させることもできない。コードの送り直しも止まる
    assert.match(verify('xxxx', 'HANAKO@example.com').error, /1時間ほど/);
    get({ action: 'send_auth_code', ...who });
    assert.equal(mails.length, 2);
});

test('コードを送っていない人の分は数えない（他人の受付を止めさせない）', () => {
    const { get, cache } = loadGas();
    for (let i = 0; i < 20; i++) get({ action: 'verify_auth_code', name: 'a', email: 'b@example.com', code: '0000' });
    assert.equal(cache.size, 0);
});

// ============================================================
// Worker
// ============================================================

const GAS_URL = 'https://script.google.com/macros/s/TEST/exec';
const LEGACY = 'config/google-oauth.json';
const realFetch = globalThis.fetch;
let env, r2, calls, gas, revoke;

function fakeD1() {
    const db = new DatabaseSync(':memory:');
    const statement = (sql, params = []) => ({
        bind: (...v) => statement(sql, v),
        first: async () => db.prepare(sql).get(...params) ?? null,
        run: async () => db.prepare(sql).run(...params)
    });
    return { prepare: sql => statement(sql) };
}

beforeEach(() => {
    calls = [];
    r2 = new Map([[LEGACY, JSON.stringify({ refresh_token: 'refresh', connected_at: '2026-09-29T00:00:00.000Z' })]]);
    env = {
        ADMIN_PASSWORD: 'pw', GAS_URL, GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
        TICKETS_DB: fakeD1(),
        R2_BUCKET: {
            get: async k => (r2.has(k) ? { text: async () => r2.get(k) } : null),
            put: async (k, v) => { r2.set(k, v); },
            delete: async k => { r2.delete(k); }
        }
    };
    gas = () => ({ success: true, exhibitors: [] });
    revoke = () => new Response('{}');
    globalThis.fetch = async (url, init = {}) => {
        if (String(url) === 'https://oauth2.googleapis.com/revoke') return revoke(init.body.get('token'));
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            assert.equal(init.body.get('refresh_token'), 'refresh');
            return new Response(JSON.stringify({ access_token: 'owner' }));
        }
        const call = init.method === 'POST'
            ? { method: 'POST', ...JSON.parse(init.body) }
            : { method: 'GET', ...Object.fromEntries(new URL(url).searchParams) };
        calls.push(call);
        return new Response(JSON.stringify(gas(call)));
    };
});
afterEach(() => { globalThis.fetch = realFetch; });

const admin = async (path, body) => (await worker.fetch(new Request(`https://worker.example${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${btoa('pw')}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
}), env, { waitUntil() {} })).json();

test('管理画面の一覧は、所有者のトークンを添えて読む', async () => {
    gas = () => ({ success: true, parallelImages: true, exhibitors: [{ id: 1, email: 'hanako@example.com' }] });
    const result = await admin('/api/admin/exhibitors?spreadsheetId=sheet');
    assert.equal(result.exhibitors[0].email, 'hanako@example.com');
    assert.deepEqual(calls, [{ method: 'POST', action: 'get_exhibitors', spreadsheetId: 'sheet', accessToken: 'owner' }]);
});

test('GASをデプロイするまでの間も、管理画面の一覧は読める', async () => {
    gas = call => (call.method === 'POST'
        ? { success: false, error: '未対応のアクションです: get_exhibitors。Apps Scriptの…' }
        : { success: true, exhibitors: [{ id: 1, email: 'hanako@example.com' }] });
    const result = await admin('/api/admin/exhibitors?spreadsheetId=sheet');
    assert.equal(result.exhibitors[0].email, 'hanako@example.com');
});

test('本人確認で断られたときは、確認なしの読み方へ逃げずに理由を出す', async () => {
    gas = () => ({ success: false, error: 'Googleアカウントの認証を確認できませんでした' });
    const result = await admin('/api/admin/exhibitors?spreadsheetId=sheet');
    assert.match(result.error, /認証を確認できません/);
    assert.equal(calls.length, 1);
});

test('確認メールの再送は、所有者のトークンを添えて頼む', async () => {
    gas = () => ({ success: true, results: [] });
    await admin('/api/admin/resend-confirmation', { spreadsheetId: 'sheet', rowIds: [1], testEmail: '' });
    assert.equal(calls[0].accessToken, 'owner');
    assert.deepEqual(calls[0].rowIds, [1]);
});

test('画像フォルダの一覧も、所有者のトークンを添えて読む。GASをデプロイするまでの間も読める', async () => {
    gas = () => ({ success: true, folders: [{ id: 'f' }] });
    assert.deepEqual((await admin('/api/admin/image-folders')).folders, [{ id: 'f' }]);
    assert.deepEqual(calls, [{ method: 'POST', action: 'list_image_folders', accessToken: 'owner' }]);

    gas = call => (call.method === 'POST'
        ? { success: false, error: '未対応のアクションです: list_image_folders。Apps Scriptの…' }
        : { success: true, folders: [{ id: 'old' }] });
    assert.deepEqual((await admin('/api/admin/image-folders')).folders, [{ id: 'old' }]);
    // URLはログに残るので、トークンは載せない
    assert.deepEqual(calls.at(-1), { method: 'GET', action: 'list_image_folders' });
});

test('SNS投稿の画像の変換も、所有者のトークンを添えて頼む', async () => {
    gas = () => ({ success: true, base64: btoa('jpeg') });
    const toGas = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const target = String(url);
        if (target.startsWith(GAS_URL) || target.startsWith('https://oauth2.')) return toGas(url, init);
        // DriveはPNGしか返さない。Instagramへの投稿そのものは、ここでは見ない
        if (/googleusercontent|drive\.google/.test(target)) return new Response('png', { headers: { 'Content-Type': 'image/png' } });
        return new Response('{"error":{"message":"stub"}}', { status: 400 });
    };
    const saved = [];
    env.R2_BUCKET.put = async (key, _body, options) => { saved.push(options.httpMetadata.contentType); };
    Object.assign(env, { R2_PUBLIC_URL: 'https://r2.example', IG_USER_ID: 'ig', FB_PAGE_ID: 'fb', FB_PAGE_ACCESS_TOKEN: 't' });

    await admin('/api/admin/social/post', {
        items: [{ exhibitorName: '花', imageFileId: 'FILE', captions: { instagram: '本文' } }], platforms: ['instagram']
    });
    assert.deepEqual(calls, [{ method: 'POST', action: 'get_image_jpeg', fileId: 'FILE', accessToken: 'owner' }]);
    assert.equal(saved[0], 'image/jpeg');
});

test('公開URL付きのR2にあったGoogle連携は、読んだときにD1へ移して消す', async () => {
    const status = await admin('/api/admin/google-oauth/status');
    assert.equal(status.connected, true);
    assert.equal(status.connectedAt, '2026-09-29T00:00:00.000Z');
    assert.equal(r2.has(LEGACY), false);
    assert.equal((await loadGoogleToken(env)).refresh_token, 'refresh');
});

test('移し替えの途中で失敗しても連携は切れず、次に読むときに移し直す', async () => {
    const remove = env.R2_BUCKET.delete;
    env.R2_BUCKET.delete = async () => { throw new Error('R2が不調'); };
    assert.equal((await loadGoogleToken(env)).refresh_token, 'refresh');
    assert.equal(r2.has(LEGACY), true);
    env.R2_BUCKET.delete = remove;
    assert.equal((await loadGoogleToken(env)).refresh_token, 'refresh');
    assert.equal(r2.has(LEGACY), false);
});

test('連携し直すと前のものは残らず、解除するとどちらからも消える', async () => {
    await saveGoogleToken(env, { refresh_token: 'new', connected_at: '2026-12-27T00:00:00.000Z' });
    assert.equal(r2.has(LEGACY), false);
    assert.equal((await loadGoogleToken(env)).refresh_token, 'new');
    await deleteGoogleToken(env);
    assert.equal(await loadGoogleToken(env), null);
});

test('誰も管理画面を開かなくても、定期実行でR2からD1へ移る', async () => {
    const jobs = [];
    const realError = console.error;
    console.error = () => {}; // 整理券の表はここでは用意しない
    try {
        await worker.scheduled({}, env, { waitUntil: p => jobs.push(p) });
        await Promise.all(jobs);
    } finally {
        console.error = realError;
    }
    assert.equal(r2.has(LEGACY), false);
    assert.equal((await loadGoogleToken(env)).refresh_token, 'refresh');
});

test('連携を解除すると、Google側でもトークンを無効にしてから控えを消す', async () => {
    const revoked = [];
    revoke = token => { revoked.push(token); return new Response('{}'); };
    assert.equal((await admin('/api/admin/google-oauth/disconnect', {})).success, true);
    assert.deepEqual(revoked, ['refresh']);
    assert.equal(await loadGoogleToken(env), null);
});

test('Google側で無効にできなかったら控えを残す。すでに無効なら、そのまま解除する', async () => {
    revoke = () => new Response('{"error":"backend_error"}', { status: 503 });
    assert.match((await admin('/api/admin/google-oauth/disconnect', {})).error, /もう一度「連携を解除」/);
    assert.equal((await loadGoogleToken(env)).refresh_token, 'refresh');

    revoke = () => new Response('{"error":"invalid_token"}', { status: 400 });
    assert.equal((await admin('/api/admin/google-oauth/disconnect', {})).success, true);
    assert.equal(await loadGoogleToken(env), null);
});
