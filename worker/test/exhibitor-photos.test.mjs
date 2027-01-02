/**
 * 出展者紹介に出す写真（公開用の写し。worker/src/exhibitor-photos.js）。
 *
 * 実行: node --test worker/test/exhibitor-photos.test.mjs
 *
 * 申込時の写真はDriveに「氏名.jpg」という名前で保存しているので、ファイルIDが分かると氏名が分かる。
 * 出展者紹介に写真を出しても、ファイルIDと氏名が公開側（一覧・控え・R2）へ出ないこと、
 * 一覧から外れた出展者の写真が残らないこと、写真の入口がバケットのほかのファイルを返さないことを確かめる。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

globalThis.caches = { default: { match: async () => null, put: async () => {} } };

const { default: worker, handlePublicExhibitorData } = await import('../src/index.js');
const { copyQueuedExhibitorPhotos, driveFileIdOf, isQuietTick, photoObjectKey, photoSheetPrefix } =
    await import('../src/exhibitor-photos.js');

const CORS = { 'Access-Control-Allow-Origin': '*' };
const GAS_URL = 'https://script.google.com/macros/s/dummy/exec';
// 写しは、このWorkerの入口から返す（R2の公開URLは使わない）
const ORIGIN = 'https://worker.example.com';
const PHOTO_URL = `${ORIGIN}/api/public/exhibitor-photo/`;
const urlOf = key => PHOTO_URL + key.slice('exhibitor-photos/'.length);
const realFetch = globalThis.fetch;

// DriveのファイルIDは33文字ほどの英数字
const FILE_HANA = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const FILE_TSUKI = '1ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const HANA = {
    id: 1, seatNumber: '', submittedAt: '2026/12/01', name: '山田 花子', email: 'hanako@example.com',
    exhibitorName: '花の店', menuName: '占い', advanceReservation: '可', selfIntro: 'はじめまして', shortPR: 'PR',
    photoUrl: `https://lh3.googleusercontent.com/d/${FILE_HANA}`, snsLinks: [], specialtyGenres: '',
    category: '占い・スピリチュアル'
};
const TSUKI = {
    ...HANA, id: 2, name: '月野 うさ子', email: 'usako@example.com', exhibitorName: '月の庭',
    photoUrl: `https://lh3.googleusercontent.com/d/${FILE_TSUKI}`
};
const PUBLIC_FIELDS = ['id', 'seatNumber', 'exhibitorName', 'menuName', 'advanceReservation', 'selfIntro',
    'shortPR', 'snsLinks', 'specialtyGenres', 'category'];
const openFields = row => Object.fromEntries(PUBLIC_FIELDS.map(field => [field, row[field]]));

/** D1 と同じ呼び方ができる、手元の SQLite */
function fakeD1() {
    const db = new DatabaseSync(':memory:');
    const statement = (sql, params = []) => ({
        bind: (...values) => statement(sql, values),
        first: async () => db.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...params) }),
        run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } })
    });
    return {
        raw: db,
        prepare: sql => statement(sql),
        async batch(list) {
            const out = [];
            for (const s of list) out.push(await s.run());
            return out;
        }
    };
}

/** R2。中身と、置いたときの設定を覚えておく */
function fakeR2() {
    const store = new Map();
    return {
        store,
        get: async key => {
            if (!store.has(key)) return null;
            const { body, options } = store.get(key);
            return {
                body,
                size: body.byteLength ?? String(body).length,
                httpMetadata: (options && options.httpMetadata) || {},
                text: async () => String(body)
            };
        },
        put: async (key, body, options) => { store.set(key, { body, options }); },
        delete: async key => { store.delete(key); },
        list: async ({ prefix = '' } = {}) => ({
            objects: [...store.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })),
            truncated: false
        })
    };
}

let env, rows, calls, driveReply, config;

beforeEach(() => {
    rows = [HANA, TSUKI];
    calls = [];
    config = { currentSpreadsheetId: 'sheet-7', eventName: '第7回', captionTemplates: {} };
    driveReply = () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
    env = {
        GAS_URL, GITHUB_REPO: 'owner/repo', GITHUB_TOKEN: 'token',
        GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
        // R2の公開URLは設定にあっても使わない（どのファイルも読めなかったため）
        R2_BUCKET: fakeR2(), R2_PUBLIC_URL: 'https://pub-unused.r2.dev', TICKETS_DB: fakeD1()
    };
    // Google連携は済んでいる（控えはR2の古い場所にあっても読める。読むとD1へ移る）
    env.R2_BUCKET.store.set('config/google-oauth.json', { body: '{"refresh_token":"refresh"}' });

    globalThis.fetch = async (input, init = {}) => {
        const target = String(input);
        if (target.startsWith('https://api.github.com/')) return new Response(JSON.stringify(config));
        if (target === 'https://oauth2.googleapis.com/token') return new Response('{"access_token":"owner-token"}');
        if (target.startsWith('https://lh3.googleusercontent.com/')) {
            calls.push({ drive: target });
            return driveReply(target);
        }
        if (target.startsWith(GAS_URL)) {
            const params = init.method === 'POST'
                ? JSON.parse(init.body)
                : Object.fromEntries(new URL(target).searchParams);
            calls.push({ method: init.method || 'GET', ...params });
            if (params.action === 'get_image_jpeg') {
                return new Response(JSON.stringify(params.accessToken === 'owner-token'
                    ? { success: true, mimeType: 'image/jpeg', base64: Buffer.from(JPEG).toString('base64') }
                    : { success: false, error: '権限がありません' }));
            }
            // 氏名・写真のURLが入った一覧は、所有者のトークンがあるときだけ
            const full = init.method === 'POST' && params.accessToken === 'owner-token';
            return new Response(JSON.stringify({ success: true, exhibitors: full ? rows : rows.map(openFields) }));
        }
        throw new Error(`想定外のfetch: ${target}`);
    };
});

afterEach(() => { globalThis.fetch = realFetch; });

/** 公開用の一覧を読む。裏で動く後片付けが終わるまで待つ */
async function readPublicList(query = '') {
    const waiting = [];
    const ctx = { waitUntil: promise => waiting.push(promise) };
    const url = new URL(`https://worker.example.com/api/public/exhibitor-data${query}`);
    const res = await handlePublicExhibitorData(null, env, CORS, url, ctx);
    const body = await res.json();
    await Promise.all(waiting);
    return body;
}

const photoKeys = () => [...env.R2_BUCKET.store.keys()].filter(key => key.startsWith('exhibitor-photos/'));
const queueRows = () => env.TICKETS_DB.raw.prepare('SELECT * FROM exhibitor_photo_queue ORDER BY queued_at, object_key').all();
async function keyOf(fileId, sheet = 'sheet-7') {
    return photoObjectKey(await photoSheetPrefix(sheet), fileId);
}

// ============================================================
// 公開側へ出るもの
// ============================================================

test('まだ写していない写真は出さず、写す順番待ちに入れる', async () => {
    const body = await readPublicList();

    assert.deepEqual(body.exhibitors.map(ex => ex.photo), [undefined, undefined]);
    assert.deepEqual(queueRows().map(row => row.file_id).sort(), [FILE_HANA, FILE_TSUKI].sort());
    assert.equal(photoKeys().length, 0);
});

test('写したあとは、写しのURLだけが一覧に入る。DriveのファイルIDも氏名も公開側へ出ない', async () => {
    await readPublicList();
    assert.equal(await copyQueuedExhibitorPhotos(env), 2);

    const body = await readPublicList();

    assert.deepEqual(body.exhibitors.map(ex => ex.photo), [
        urlOf(await keyOf(FILE_HANA)),
        urlOf(await keyOf(FILE_TSUKI))
    ]);
    assert.deepEqual(Object.keys(body.exhibitors[0]).sort(), [...PUBLIC_FIELDS, 'introImageId', 'photo'].sort());

    // 一覧の中身にも、R2に置いた名前・控えにも、ファイルIDと氏名・メールアドレスがない
    const leaked = /山田|月野|hanako@|usako@|1AbCdEf|1ZyXwVu|googleusercontent/;
    assert.doesNotMatch(JSON.stringify(body), leaked);
    for (const [key, value] of env.R2_BUCKET.store) {
        assert.doesNotMatch(key, leaked);
        if (typeof value.body === 'string') assert.doesNotMatch(value.body, leaked);
    }
});

test('写しの名前からは、もとのファイルをたどれない（ファイルIDを含まず、同じ写真なら同じ名前）', async () => {
    const key = await keyOf(FILE_HANA);

    assert.match(key, /^exhibitor-photos\/[0-9a-f]{16}\/[0-9a-f]{40}$/);
    assert.ok(!key.includes(FILE_HANA));
    assert.equal(key, await keyOf(FILE_HANA));
    assert.notEqual(key, await keyOf(FILE_TSUKI));
    // 開催回（申込シート）が違えば、置き場所も違う
    assert.notEqual(key, await keyOf(FILE_HANA, 'sheet-8'));
});

test('写真のURLの書き方が違っても、ファイルIDを取り出せる。Drive以外のURLは扱わない', () => {
    assert.equal(driveFileIdOf(`https://lh3.googleusercontent.com/d/${FILE_HANA}`), FILE_HANA);
    assert.equal(driveFileIdOf(`https://drive.google.com/file/d/${FILE_HANA}/view?usp=sharing`), FILE_HANA);
    assert.equal(driveFileIdOf(`https://drive.google.com/uc?export=view&id=${FILE_HANA}`), FILE_HANA);
    assert.equal(driveFileIdOf('https://example.com/photo.jpg'), '');
    assert.equal(driveFileIdOf(''), '');
});

test('行がずれて別の出展者を指しているときは、写真を付けない', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    // 公開用の一覧を読んだあとで行が動き、所有者用の一覧では同じ行が別の出展者になっている
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const isOwnerList = String(input).startsWith(GAS_URL) && init.method === 'POST'
            && JSON.parse(init.body).action === 'get_exhibitors';
        if (isOwnerList) {
            return new Response(JSON.stringify({ success: true, exhibitors: [{ ...TSUKI, id: 1 }, { ...HANA, id: 2 }] }));
        }
        return original(input, init);
    };

    const body = await readPublicList();

    assert.deepEqual(body.exhibitors.map(ex => [ex.exhibitorName, ex.photo]), [['花の店', undefined], ['月の庭', undefined]]);
});

test('URLで別の申込シートを指定されても、写真は読まないし写さない', async () => {
    const body = await readPublicList('?sid=someone-chosen');

    assert.deepEqual(body.exhibitors.map(ex => ex.photo), [undefined, undefined]);
    assert.equal(calls.filter(call => call.method === 'POST').length, 0);
    assert.equal(env.TICKETS_DB.raw.prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'exhibitor_photo_queue'").get().n, 0);
});

test('Googleの連携が切れていても、出展者の内容は表示できる（写真だけ出ない）', async () => {
    env.R2_BUCKET.store.delete('config/google-oauth.json');

    const body = await readPublicList();

    assert.equal(body.success, true);
    assert.deepEqual(body.exhibitors.map(ex => [ex.exhibitorName, ex.photo]), [['花の店', undefined], ['月の庭', undefined]]);
});

// ============================================================
// 写すとき
// ============================================================

test('写真は縮めたものを受け取り、長く覚えてよい設定でR2に置く', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    assert.deepEqual(calls.filter(call => call.drive).map(call => call.drive).sort(), [
        `https://lh3.googleusercontent.com/d/${FILE_HANA}=s480-rj`,
        `https://lh3.googleusercontent.com/d/${FILE_TSUKI}=s480-rj`
    ].sort());
    const saved = env.R2_BUCKET.store.get(await keyOf(FILE_HANA));
    assert.deepEqual([...saved.body], [...JPEG]);
    assert.deepEqual(saved.options.httpMetadata,
        { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000, immutable' });
    assert.equal(queueRows().length, 0);
});

test('縮めたものを受け取れない写真は、所有者のトークンを添えてGASから受け取る', async () => {
    driveReply = () => new Response('Forbidden', { status: 403 });
    await readPublicList();

    assert.equal(await copyQueuedExhibitorPhotos(env), 2);

    assert.deepEqual(calls.find(call => call.action === 'get_image_jpeg' && call.fileId === FILE_HANA),
        { method: 'POST', action: 'get_image_jpeg', fileId: FILE_HANA, accessToken: 'owner-token' });
    assert.equal(photoKeys().length, 2);
});

test('画像ではないもの・大きすぎるものは置かない', async () => {
    rows = [HANA];
    driveReply = () => new Response('<html>ログインしてください</html>', { headers: { 'Content-Type': 'text/html' } });
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const isJpegRequest = String(input).startsWith(GAS_URL) && init.method === 'POST'
            && JSON.parse(init.body).action === 'get_image_jpeg';
        if (isJpegRequest) {
            return new Response(JSON.stringify({ success: true, base64: 'A'.repeat(2 * 1024 * 1024) }));
        }
        return original(input, init);
    };
    await readPublicList();

    assert.equal(await copyQueuedExhibitorPhotos(env), 0);
    assert.equal(photoKeys().length, 0);
});

test('取れない写真は回数を数え、5回でやめる。1日たったらもう一度だけ試す', async () => {
    rows = [HANA];
    driveReply = () => new Response('Not Found', { status: 404 });
    const original = globalThis.fetch;
    let askedGas = 0;
    globalThis.fetch = async (input, init = {}) => {
        const isJpegRequest = String(input).startsWith(GAS_URL) && init.method === 'POST'
            && JSON.parse(init.body).action === 'get_image_jpeg';
        if (isJpegRequest) {
            askedGas++;
            return new Response(JSON.stringify({ success: false, error: 'ファイルがありません' }));
        }
        return original(input, init);
    };
    await readPublicList();

    for (let i = 0; i < 7; i++) await copyQueuedExhibitorPhotos(env);

    assert.equal(queueRows()[0].tries, 5);
    assert.equal(askedGas, 5);

    // 一覧を作り直しても、順番待ちに入れ直して回数を戻すことはしない
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    assert.equal(queueRows()[0].tries, 5);

    env.TICKETS_DB.raw.prepare('UPDATE exhibitor_photo_queue SET last_try = ?').run(Date.now() - 25 * 60 * 60 * 1000);
    await copyQueuedExhibitorPhotos(env);
    assert.equal(queueRows()[0].tries, 6);
});

test('1回の定期実行で写すのは12枚まで。残りは次の回に回す', async () => {
    rows = Array.from({ length: 30 }, (_, i) => ({
        ...HANA, id: i + 1, exhibitorName: `出展${i + 1}`,
        photoUrl: `https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrStUvWxYz01234${String(i).padStart(2, '0')}`
    }));
    await readPublicList();
    assert.equal(queueRows().length, 30);

    assert.equal(await copyQueuedExhibitorPhotos(env), 12);
    assert.equal(await copyQueuedExhibitorPhotos(env), 12);
    assert.equal(await copyQueuedExhibitorPhotos(env), 6);
    assert.equal(photoKeys().length, 30);
});

// ============================================================
// 片付け
// ============================================================

test('一覧から外れた出展者（キャンセルなど）の写しは消す。順番待ちからも外す', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    assert.equal(photoKeys().length, 2);

    rows = [HANA];
    const body = await readPublicList();

    assert.deepEqual(photoKeys(), [await keyOf(FILE_HANA)]);
    assert.equal(body.exhibitors.length, 1);
});

test('写す前に一覧から外れた出展者の写真は、写さない', async () => {
    await readPublicList();
    rows = [HANA];
    await readPublicList();

    assert.deepEqual(queueRows().map(row => row.file_id), [FILE_HANA]);
});

test('写真を替えると、新しい写真を写し、前の写しは消す', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    const replaced = '1NewPhotoFileIdAbCdEfGhIjKlMnOpQrS';
    rows = [{ ...HANA, photoUrl: `https://lh3.googleusercontent.com/d/${replaced}` }, TSUKI];
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    const body = await readPublicList();

    assert.deepEqual(photoKeys().sort(), [await keyOf(replaced), await keyOf(FILE_TSUKI)].sort());
    assert.equal(body.exhibitors[0].photo, urlOf(await keyOf(replaced)));
});

test('一覧の写真が1枚も読めなかったときは、写しを消さない（読み違いで全部消さない）', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    rows = [{ ...HANA, photoUrl: '' }, { ...TSUKI, photoUrl: '' }];
    await readPublicList();

    assert.equal(photoKeys().length, 2);
});

test('ほかの置き場所のもの（控え・SNS投稿の画像・前の開催回の写し）には触らない', async () => {
    const others = ['social/images/abc.jpg', 'cache/other.json', `${await photoSheetPrefix('sheet-6')}${'a'.repeat(40)}`];
    others.forEach(key => env.R2_BUCKET.store.set(key, { body: 'keep' }));
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    rows = [HANA];
    await readPublicList();

    others.forEach(key => assert.ok(env.R2_BUCKET.store.has(key), key));
});

// ============================================================
// 出展者紹介に渡す項目
// ============================================================

test('公開用の一覧に入るのは、決めた項目だけ。出展カテゴリと席番号は、そのまま渡す', async () => {
    rows = [{ ...HANA, seatNumber: 'A-12' }, { ...TSUKI, category: '物販' }];
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);

    const body = await readPublicList('?nocache=1');

    assert.deepEqual(body.exhibitors.map(ex => [ex.exhibitorName, ex.category, ex.seatNumber]),
        [['花の店', '占い・スピリチュアル', 'A-12'], ['月の庭', '物販', '']]);
    assert.deepEqual(Object.keys(body.exhibitors[0]).sort(), [
        'advanceReservation', 'category', 'exhibitorName', 'id', 'introImageId', 'menuName', 'photo',
        'seatNumber', 'selfIntro', 'shortPR', 'snsLinks', 'specialtyGenres'
    ]);
});

test('GASが古くて出展カテゴリが届かないあいだは、項目ごと付けない（ページはカテゴリのボタンを出さない）', async () => {
    rows = [{ ...HANA, category: undefined }, { ...TSUKI, category: '' }];

    const body = await readPublicList();

    body.exhibitors.forEach(ex => assert.ok(!('category' in ex), ex.exhibitorName));
});

// ============================================================
// 写真の入口（出展者紹介のページが写しを読むところ）
// ============================================================

const ask = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, { waitUntil() {} });

test('一覧に入った写真のURLを開くと、写した写真が返る。端末に長く覚えてもらう設定が付く', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    const body = await readPublicList('?nocache=1');
    const photoUrl = new URL(body.exhibitors[0].photo);
    assert.equal(photoUrl.origin, ORIGIN, 'R2の公開URLではなく、このWorkerの入口を指す');

    const res = await ask(photoUrl.pathname);

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(res.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), JPEG);

    const head = await ask(photoUrl.pathname, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
});

test('写真の入口は、写しの置き場所のほかのファイルを返さない', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    const key = await keyOf(FILE_HANA);
    const [sheet, name] = key.slice('exhibitor-photos/'.length).split('/');
    // バケットには、ほかの用途のファイルも入っている
    env.R2_BUCKET.store.set('cache/exhibitor-data/default__default.json', { body: '{"secret":"x"}' });
    env.R2_BUCKET.store.set('social/pending/job.json', { body: '{"secret":"x"}' });

    const refused = [
        '/api/public/exhibitor-photo/',
        `/api/public/exhibitor-photo/${sheet}`,
        `/api/public/exhibitor-photo/${sheet}/`,
        `/api/public/exhibitor-photo/${sheet}/${name}/`,
        `/api/public/exhibitor-photo/${sheet}/${name}.jpg`,
        `/api/public/exhibitor-photo/${sheet}/${name.slice(0, 39)}`,
        `/api/public/exhibitor-photo/${sheet}/${name.toUpperCase()}`,
        `/api/public/exhibitor-photo/${sheet.slice(0, 15)}/${name}`,
        '/api/public/exhibitor-photo/config/google-oauth.json',
        '/api/public/exhibitor-photo/..%2F..%2Fconfig%2Fgoogle-oauth.json',
        '/api/public/exhibitor-photo/%2e%2e/%2e%2e/config/google-oauth.json',
        '/api/public/exhibitor-photo/../../cache/exhibitor-data/default__default.json',
        `/api/public/exhibitor-photo/${'0'.repeat(16)}/${'0'.repeat(40)}`
    ];
    for (const path of refused) {
        const res = await ask(path);
        assert.notEqual(res.status, 200, path);
        const text = await res.text();
        assert.ok(!text.includes('secret') && !text.includes('refresh'), path);
    }

    // 正しい名前なら返る（上の断り方が、何でも断っているだけではないこと）
    assert.equal((await ask(`/api/public/exhibitor-photo/${sheet}/${name}`)).status, 200);
});

test('写真の入口は、画像として置いたものだけを返す。読む以外の操作は受け付けない', async () => {
    const prefix = await photoSheetPrefix('sheet-7');
    const key = `${prefix}${'a'.repeat(40)}`;
    const path = `/api/public/exhibitor-photo/${key.slice('exhibitor-photos/'.length)}`;

    // 置き場所に、画像ではないものが紛れ込んでいても返さない
    env.R2_BUCKET.store.set(key, { body: '<script>x</script>', options: { httpMetadata: { contentType: 'text/html' } } });
    assert.equal((await ask(path)).status, 404);
    env.R2_BUCKET.store.set(key, { body: 'x', options: {} });
    assert.equal((await ask(path)).status, 404);

    env.R2_BUCKET.store.set(key, { body: JPEG, options: { httpMetadata: { contentType: 'image/jpeg' } } });
    assert.equal((await ask(path)).status, 200);
    for (const method of ['POST', 'PUT', 'DELETE']) {
        assert.equal((await ask(path, { method })).status, 405, method);
    }
    assert.ok(env.R2_BUCKET.store.has(key), '消されていない');
});

test('このWorkerのURLが分からないとき・R2がないときは、写真を付けない（一覧は出る）', async () => {
    await readPublicList();
    await copyQueuedExhibitorPhotos(env);
    const { planExhibitorPhotos } = await import('../src/exhibitor-photos.js');

    for (const origin of [undefined, '', 'http://worker.example.com', 'https://worker.example.com/x']) {
        const plan = await planExhibitorPhotos(env, 'sheet-7', origin);
        assert.equal(plan.urlFor(HANA), null, String(origin));
    }
    assert.equal((await planExhibitorPhotos({ ...env, R2_BUCKET: undefined }, 'sheet-7', ORIGIN)).urlFor(HANA), null);
    assert.equal((await planExhibitorPhotos(env, 'sheet-7', ORIGIN)).urlFor(HANA), urlOf(await keyOf(FILE_HANA)));
});

// ============================================================
// 定期実行
// ============================================================

test('定期実行で、順番待ちの写真が写る', async () => {
    // 定期実行のほかの処理が使う表を、本番と同じ定義で用意しておく
    env.TICKETS_DB.raw.exec(readFileSync(new URL('../schema/tickets.sql', import.meta.url), 'utf8'));
    await readPublicList();
    const waiting = [];

    await worker.scheduled({}, env, { waitUntil: promise => waiting.push(promise) });
    await Promise.all(waiting);

    assert.equal(photoKeys().length, 2);
});

test('SNSの予約投稿などが動いた回は、写真を写さない（外部を呼べる回数を分け合わない）', () => {
    const done = value => ({ status: 'fulfilled', value });
    const idleTickets = { lotteries: 0, delivered: 0, reminded: 0, recovered: 0, stuck: 0 };

    assert.equal(isQuietTick([done(0), done(idleTickets)]), true);
    assert.equal(isQuietTick([done(2), done(idleTickets)]), false);
    assert.equal(isQuietTick([done(0), done({ ...idleTickets, delivered: 3 })]), false);
    assert.equal(isQuietTick([done(0), { status: 'rejected', reason: new Error('x') }]), false);
});
