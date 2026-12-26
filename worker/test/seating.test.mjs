/**
 * 座席配置の保存API（worker/src/seating.js）。
 *
 * 実行: node --test worker/test/seating.test.mjs
 *
 * 管理画面とAIが同じ配置を編集するので、黙って上書きしないこと・AIの変更を戻せること・
 * AIの接続キーでできる範囲が配置の読み書きに限られることを確かめる。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { planSeatNumbers, resetSeatingCache } from '../src/seating.js';

const GAS_URL = 'https://script.google.com/macros/s/TEST/exec';
const realFetch = globalThis.fetch;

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
        prepare: sql => statement(sql),
        async batch(list) {
            db.exec('BEGIN');
            try {
                const out = [];
                for (const s of list) out.push(await s.run());
                db.exec('COMMIT');
                return out;
            } catch (e) {
                db.exec('ROLLBACK');
                throw e;
            }
        }
    };
}

let env, sentToGas, config, gasReply;

beforeEach(() => {
    resetSeatingCache();
    sentToGas = [];
    config = { eventName: '第7回', currentSpreadsheetId: 'sheet-7' };
    gasReply = () => ({ success: true, applicants: [] });
    env = {
        ADMIN_PASSWORD: 'pw', GAS_URL, GITHUB_REPO: 'o/r', GITHUB_TOKEN: 't',
        GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
        TICKETS_DB: fakeD1(),
        R2_BUCKET: { get: async () => ({ text: async () => '{"refresh_token":"r"}' }) }
    };
    globalThis.fetch = async (url, init = {}) => {
        const target = String(url);
        if (target.startsWith('https://api.github.com/')) return new Response(JSON.stringify(config));
        if (target === 'https://oauth2.googleapis.com/token') return new Response('{"access_token":"owner-token"}');
        if (target === GAS_URL) {
            const payload = JSON.parse(init.body);
            sentToGas.push(payload);
            return new Response(JSON.stringify(gasReply(payload)));
        }
        throw new Error(`unexpected fetch: ${target}`);
    };
});
afterEach(() => { globalThis.fetch = realFetch; });

const ADMIN = btoa('pw');
async function call(method, path, { body, token = ADMIN } = {}) {
    const response = await worker.fetch(new Request(`https://worker.example/api/seats${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined
    }), env, { waitUntil() {} });
    return { status: response.status, data: await response.json() };
}
const seat = (seatNumber, name, applicantKey, extra = {}) => ({ id: seatNumber, seatNumber, name, applicantKey, isPlaced: true, ...extra });
const layoutOf = (...booths) => ({ version: 5, booths });
const save = (baseVersion, layout, opts = {}) => call('POST', '/layout', { body: { baseVersion, layout, ...opts.body }, token: opts.token });

test('認証: パスワードもキーも無い・違うなら断る', async () => {
    for (const token of [null, btoa('wrong'), 'seat_wrong', '']) {
        assert.equal((await call('GET', '/state', { token })).status, 401);
    }
});

test('保存と読み込み。手元と同じ版なら中身を省く', async () => {
    assert.deepEqual((await call('GET', '/state')).data, { eventId: 'sheet-7', eventName: '第7回', version: 0, layout: null });

    const first = await save(0, layoutOf(seat('A-1', '店', 'k1')));
    assert.equal(first.data.version, 1);
    const state = (await call('GET', '/state')).data;
    assert.equal(state.layout.booths[0].name, '店');
    assert.equal(state.updatedBy, 'admin');

    const same = (await call('GET', '/state?known=1')).data;
    assert.equal(same.unchanged, true);
    assert.equal(same.layout, undefined);
});

test('競合: 古い版をもとにした保存は断り、先の内容を残す', async () => {
    await save(0, layoutOf(seat('A-1', '最初')));
    assert.equal((await save(1, layoutOf(seat('A-1', '先に保存')))).data.version, 2);

    const late = await save(1, layoutOf(seat('A-1', '後から')));
    assert.equal(late.status, 409);
    assert.equal(late.data.code, 'conflict');
    assert.equal(late.data.version, 2);
    assert.equal((await save(0, layoutOf(seat('A-1', '新規のつもり')))).status, 409);
    assert.equal((await call('GET', '/state')).data.layout.booths[0].name, '先に保存');
});

test('開催回ごとに分かれ、切り替わったあとに前回の配置を書き込まない', async () => {
    await save(0, layoutOf(seat('A-1', '第7回の店')), { body: { eventId: 'sheet-7' } });
    config = { eventName: '第8回', currentSpreadsheetId: 'sheet-8' };
    resetSeatingCache();

    assert.equal((await call('GET', '/state')).data.layout, null);
    const stale = await save(1, layoutOf(seat('A-1', '第7回の店')), { body: { eventId: 'sheet-7' } });
    assert.equal(stale.data.code, 'event_changed');
});

test('壊れたデータは保存しない', async () => {
    for (const layout of [null, {}, { booths: 'x' }, layoutOf(...Array(1001).fill(seat('A-1', '店')))]) {
        assert.equal((await save(0, layout)).status, 400);
    }
    assert.equal((await call('POST', '/layout', { body: { layout: layoutOf() } })).status, 400, 'baseVersion が無い');
});

test('接続キー: 配置の読み書きだけができ、シートへの書き込みとキーの操作はできない', async () => {
    const { data: { key } } = await call('POST', '/key');
    assert.match(key, /^seat_[A-Za-z0-9_-]{43}$/);

    assert.equal((await call('GET', '/state', { token: key })).status, 200);
    await save(0, layoutOf(seat('A-1', '店')), { token: key });
    assert.equal((await call('GET', '/state')).data.updatedBy, 'ai');

    for (const [method, path] of [['GET', '/sheet-plan'], ['POST', '/sheet-write'], ['GET', '/key'], ['POST', '/key'], ['POST', '/key/revoke']]) {
        assert.equal((await call(method, path, { token: key, body: method === 'POST' ? {} : undefined })).status, 403, path);
    }
    const admin = await worker.fetch(new Request('https://worker.example/api/admin/exhibitors', { headers: { Authorization: `Bearer ${key}` } }), env, {});
    assert.equal(admin.status, 401, 'ほかの管理機能には使えない');
    assert.equal(sentToGas.length, 0);
});

test('接続キー: 発行し直すと前のキーは使えなくなり、止めると誰も使えない', async () => {
    const first = (await call('POST', '/key')).data.key;
    const second = (await call('POST', '/key')).data.key;
    assert.equal((await call('GET', '/state', { token: first })).status, 401);
    assert.equal((await call('GET', '/state', { token: second })).status, 200);

    const status = (await call('GET', '/key')).data;
    assert.equal(status.issued, true);
    assert.ok(status.lastUsedAt);
    assert.equal(status.key, undefined, 'あとから値は見られない');

    await call('POST', '/key/revoke', { body: {} });
    assert.equal((await call('GET', '/state', { token: second })).status, 401);
});

test('履歴: AIの変更はそのつど残り、戻したことも取り消せる', async () => {
    const { data: { key } } = await call('POST', '/key');
    await save(0, layoutOf(seat('A-1', '手で置いた')));
    await save(1, layoutOf(seat('A-1', 'AI-1')), { token: key, body: { note: '入れ替え' } });
    await save(2, layoutOf(seat('A-1', 'AI-2')), { token: key });

    const history = (await call('GET', '/history')).data.history;
    assert.deepEqual(history.map(h => [h.version, h.updatedBy, h.note]), [[2, 'ai', '入れ替え'], [1, 'admin', '']]);

    const restored = await call('POST', '/restore', { body: { version: 1, baseVersion: 3 } });
    assert.equal(restored.data.version, 4);
    assert.equal(restored.data.layout.booths[0].name, '手で置いた');
    const undo = await call('POST', '/restore', { body: { version: 3, baseVersion: 4 } });
    assert.equal(undo.data.layout.booths[0].name, 'AI-2');
    assert.equal((await call('POST', '/restore', { body: { version: 99, baseVersion: 5 } })).status, 404);
});

test('履歴: 管理画面の自動保存は間引き、件数には上限がある', async () => {
    await save(0, layoutOf(seat('A-1', '0')));
    for (let v = 1; v <= 5; v++) await save(v, layoutOf(seat('A-1', String(v))));
    assert.equal((await call('GET', '/history')).data.history.length, 1);

    const { data: { key } } = await call('POST', '/key');
    for (let v = 6; v <= 80; v++) await save(v, layoutOf(seat('A-1', String(v))), { token: key });
    const { history } = (await call('GET', '/history')).data;
    assert.ok(history.length <= 60);
    assert.equal(history[0].version, 80, '新しいものを残す');
});

test('出展者データ: 所有者のトークンを添えて今回のシートを読む', async () => {
    gasReply = () => ({ success: true, applicants: [{ key: 'k1', exhibitorName: '店' }] });
    assert.equal((await call('GET', '/applicants')).data.applicants[0].exhibitorName, '店');
    assert.deepEqual(sentToGas, [{ action: 'get_seating_applicants', spreadsheetId: 'sheet-7', accessToken: 'owner-token' }]);
});

test('GASが古いときは、デプロイが必要だと伝える', async () => {
    gasReply = () => ({ success: false, error: '未対応のアクションです: get_seating_applicants。' });
    const { status, data } = await call('GET', '/applicants');
    assert.equal(status, 500);
    assert.match(data.error, /GASをデプロイ/);
});

test('シートへの反映: 見比べてから、確認した内容だけを書き込む', async () => {
    const applicants = [
        { key: 'k1', exhibitorName: 'A店', seatNumber: '' },
        { key: 'k2', exhibitorName: 'B店', seatNumber: 'A-02' },
    ];
    gasReply = p => (p.action === 'write_seat_numbers' ? { success: true, written: 1, skipped: [] } : { success: true, applicants });
    await save(0, layoutOf(seat('A-01', 'A店', 'k1'), seat('A-02', 'B店', 'k2')));

    const plan = (await call('GET', '/sheet-plan')).data;
    assert.deepEqual(plan.changes, [{ key: 'k1', exhibitorName: 'A店', from: '', to: 'A-01' }]);
    assert.equal(plan.same, 1);

    assert.equal((await call('POST', '/sheet-write', { body: { entries: plan.changes } })).data.written, 1);
    assert.deepEqual(sentToGas.at(-1).entries, [{ key: 'k1', seatNumber: 'A-01', expected: '', exhibitorName: 'A店' }]);
});

test('シートへの反映: 「キャンセル」や数式になる番号は送らない', async () => {
    for (const to of ['キャンセル', '=1+1', '+A1', 'A\n1', 'x'.repeat(21)]) {
        const r = await call('POST', '/sheet-write', { body: { entries: [{ key: 'k', from: '', to }] } });
        assert.equal(r.status, 400, to);
    }
    assert.equal(sentToGas.length, 0);
});

test('planSeatNumbers: 席が未定の人の番号は残し、別の人と重なるときだけ空欄に戻す', () => {
    const plan = planSeatNumbers(layoutOf(
        seat('A-01', 'A店', 'k1'),
        seat('A-02', '空き', undefined, { isEmptySlot: true }),
        seat('', 'B店', 'k2', { isPlaced: false }),
        seat('B-01', '本部'),
        seat('B-02', 'やめた店', 'gone'),
        seat('', '番号なし', 'k5'),
    ), [
        { key: 'k1', exhibitorName: 'A店', seatNumber: 'Z-9' },
        { key: 'k2', exhibitorName: 'B店', seatNumber: 'ａ－01' },
        { key: 'k3', exhibitorName: 'C店', seatNumber: 'C-05' },
        { key: 'k4', exhibitorName: 'D店', seatNumber: 'A-02' },
        { key: 'k5', exhibitorName: '番号なし', seatNumber: '' },
    ]);
    assert.deepEqual(plan.changes, [
        { key: 'k2', exhibitorName: 'B店', from: 'ａ－01', to: '' },
        { key: 'k1', exhibitorName: 'A店', from: 'Z-9', to: 'A-01' },
    ]);
    assert.deepEqual(plan.unplaced, [
        { exhibitorName: 'B店', seatNumber: '' }, { exhibitorName: 'C店', seatNumber: 'C-05' }, { exhibitorName: 'D店', seatNumber: 'A-02' }
    ]);
    assert.deepEqual(plan.leftover, [{ exhibitorName: 'やめた店', seatNumber: 'B-02' }]);
    assert.deepEqual(plan.unnumbered, ['番号なし']);
});

test('planSeatNumbers: 同じ番号の席が2つあれば知らせる', () => {
    const plan = planSeatNumbers(layoutOf(seat('A-1', 'A店', 'k1'), seat('Ａ－1', 'B店', 'k2')), []);
    assert.deepEqual(plan.duplicates, [{ seatNumber: 'A-1', names: ['A店', 'B店'] }]);
});
