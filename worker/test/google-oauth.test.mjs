/**
 * Google連携のトークンの保管（worker/src/google-oauth.js）。
 *
 * 実行: node --test worker/test/google-oauth.test.mjs
 *
 * 以前は公開URLの付いたR2バケットに保存していた。D1へ移したあとR2に残らないこと、
 * 途中で失敗しても連携が失われないこと、解除したらGoogle側でも無効になることを確かめる。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { getGoogleUserAccessToken } from '../src/google-oauth.js';
import { connectedD1, fakeD1, fakeR2 } from './helpers/bindings.mjs';

const LEGACY_KEY = 'config/google-oauth.json';
const LEGACY = { [LEGACY_KEY]: JSON.stringify({ refresh_token: 'old-refresh', connected_at: '2026-08-01T00:00:00.000Z' }) };

const real = { fetch: globalThis.fetch, error: console.error, log: console.log };
let revokeResponse, revoked, refreshedWith;

beforeEach(() => {
    revoked = [];
    refreshedWith = [];
    revokeResponse = () => new Response('{}');
    console.error = () => {};
    console.log = () => {};
    globalThis.fetch = async (url, init = {}) => {
        const body = new URLSearchParams(init.body);
        if (String(url) === 'https://oauth2.googleapis.com/revoke') {
            revoked.push(body.get('token'));
            return revokeResponse();
        }
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            if (body.get('grant_type') === 'authorization_code') {
                return new Response(JSON.stringify({ refresh_token: 'new-refresh', access_token: 'a' }));
            }
            refreshedWith.push(body.get('refresh_token'));
            return new Response(JSON.stringify({ access_token: 'owner-token' }));
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
});
afterEach(() => {
    globalThis.fetch = real.fetch;
    console.error = real.error;
    console.log = real.log;
});

const makeEnv = (overrides = {}) => ({
    ADMIN_PASSWORD: 'pw', GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
    TICKETS_DB: fakeD1(), R2_BUCKET: fakeR2(), ...overrides
});
const storedToken = env => {
    const row = env.TICKETS_DB.sqlite.prepare('SELECT refresh_token FROM google_oauth_token').get();
    return row ? row.refresh_token : null;
};
async function admin(env, method, action) {
    const res = await worker.fetch(new Request(`https://worker.example/api/admin/google-oauth/${action}`, {
        method, headers: { Authorization: `Bearer ${btoa('pw')}` }
    }), env, {});
    return { status: res.status, data: await res.json() };
}

test('定期実行だけで、R2のトークンがD1へ移り、R2からは消える', async () => {
    const env = makeEnv({ R2_BUCKET: fakeR2(LEGACY) });
    const jobs = [];
    await worker.scheduled({}, env, { waitUntil: p => jobs.push(p) });
    await Promise.all(jobs);

    assert.equal(env.R2_BUCKET.store.has(LEGACY_KEY), false);
    assert.equal(storedToken(env), 'old-refresh');
    // 連携した日時も引き継ぐ
    const { data } = await admin(env, 'GET', 'status');
    assert.deepEqual([data.connected, data.connectedAt, data.hasStorage], [true, '2026-08-01T00:00:00.000Z', true]);
});

test('定期実行より先に使われても、連携は切れない', async () => {
    const env = makeEnv({ R2_BUCKET: fakeR2(LEGACY) });

    assert.equal(await getGoogleUserAccessToken(env), 'owner-token');
    assert.deepEqual(refreshedWith, ['old-refresh']);
    assert.equal(env.R2_BUCKET.store.has(LEGACY_KEY), false);
});

test('連携し直したあとにR2の古いファイルが見つかっても、上書きせずに消す', async () => {
    const env = makeEnv({ TICKETS_DB: connectedD1(), R2_BUCKET: fakeR2(LEGACY) });

    await getGoogleUserAccessToken(env);

    assert.deepEqual(refreshedWith, ['refresh']);
    assert.equal(env.R2_BUCKET.store.has(LEGACY_KEY), false);
});

test('D1に書けなかったら、R2のファイルは消さない', async () => {
    const env = makeEnv({
        TICKETS_DB: { prepare: () => ({ run: async () => { throw new Error('D1 unavailable'); } }) },
        R2_BUCKET: fakeR2(LEGACY)
    });

    await assert.rejects(getGoogleUserAccessToken(env), /D1 unavailable/);
    assert.equal(env.R2_BUCKET.store.has(LEGACY_KEY), true);
});

test('R2から消せなかったときは、連携は使えたまま、次に使うときに消し直す', async () => {
    const bucket = fakeR2(LEGACY);
    const remove = bucket.delete;
    bucket.delete = async () => { throw new Error('R2 unavailable'); };
    const env = makeEnv({ R2_BUCKET: bucket });

    assert.equal(await getGoogleUserAccessToken(env), 'owner-token');
    assert.equal(bucket.store.has(LEGACY_KEY), true);

    bucket.delete = remove;
    await getGoogleUserAccessToken(env);
    assert.equal(bucket.store.has(LEGACY_KEY), false);
});

test('連携すると、D1にだけ保存される。同じ連携リンクは2度使えない', async () => {
    const env = makeEnv();
    const { data } = await admin(env, 'GET', 'start');
    const state = new URL(data.url).searchParams.get('state');
    const callback = async () => (await worker.fetch(
        new Request(`https://worker.example/oauth/google/callback?code=c&state=${state}`), env, {})).text();

    assert.match(await callback(), /連携が完了しました/);
    assert.equal(storedToken(env), 'new-refresh');
    assert.equal(env.R2_BUCKET.store.size, 0, '公開バケットには何も置かない');

    assert.match(await callback(), /無効か、期限切れ/);
});

test('知らないstateや期限切れのstateでは、連携できない', async () => {
    const env = makeEnv();
    const open = async state => (await worker.fetch(
        new Request(`https://worker.example/oauth/google/callback?code=c&state=${state}`), env, {})).text();

    assert.match(await open('guess'), /無効か、期限切れ/);

    const { data } = await admin(env, 'GET', 'start');
    env.TICKETS_DB.sqlite.exec('UPDATE google_oauth_state SET created_at = created_at - 11 * 60 * 1000');
    assert.match(await open(new URL(data.url).searchParams.get('state')), /有効期限（10分）が切れています/);
    assert.equal(storedToken(env), null);
});

test('解除すると、Google側でトークンを無効にしてから控えを消す', async () => {
    const env = makeEnv({ R2_BUCKET: fakeR2(LEGACY) });

    assert.deepEqual((await admin(env, 'POST', 'disconnect')).data, { success: true });
    assert.deepEqual(revoked, ['old-refresh']);
    assert.equal(storedToken(env), null);
    assert.equal(env.R2_BUCKET.store.size, 0);
    assert.equal((await admin(env, 'GET', 'status')).data.connected, false);
});

test('すでに無効なトークンなら、そのまま解除できる', async () => {
    const env = makeEnv({ TICKETS_DB: connectedD1() });
    revokeResponse = () => new Response('{"error":"invalid_token"}', { status: 400 });

    assert.equal((await admin(env, 'POST', 'disconnect')).data.success, true);
    assert.equal(storedToken(env), null);
});

test('Google側で無効にできなかったら、控えを残してやり直せるようにする', async () => {
    const env = makeEnv({ TICKETS_DB: connectedD1() });
    revokeResponse = () => new Response('busy', { status: 503 });

    const { status, data } = await admin(env, 'POST', 'disconnect');
    assert.equal(status, 500);
    assert.match(data.error, /無効にできませんでした/);
    assert.equal(storedToken(env), 'refresh');
});
