/**
 * 出展者の氏名・連絡先を含むデータの中継（管理画面 → Worker → GAS）。
 *
 * 実行: node --test worker/test/owner-read.test.mjs
 *
 * 管理画面の認証を通ったときだけ、所有アカウントのトークンを添えてGASから読む。
 * GASの反映は持ち主がボタンを押したときなので、Workerだけ先に新しくなっている間も、
 * 古いGASのまま管理画面が動くことを確かめる。
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { connectedD1, fakeD1, fakeR2 } from './helpers/bindings.mjs';

const GAS_URL = 'https://script.google.com/macros/s/TEST/exec';
const EXHIBITORS = { success: true, parallelImages: true, exhibitors: [{ id: 1, exhibitorName: '花', name: '山田 花子', email: 'hanako@example.com' }] };
const FOLDERS = { success: true, folders: [{ id: 'f1', name: 'SNS画像', imageCount: 3 }] };
// トークン付きの読み取りを知らない、以前のGASの返事（gas/code.gs の doPost と同じ文言）
const OLD_GAS_REPLY = action => ({ success: false, error: `未対応のアクションです: ${action}。Apps Scriptのデプロイ済みバージョンが古い可能性があります` });

const realFetch = globalThis.fetch;
const realError = console.error;
let posted, gotten, oldGas, replies, others;

beforeEach(() => {
    posted = [];
    gotten = [];
    oldGas = false;
    replies = { get_exhibitors: EXHIBITORS, list_image_folders: FOLDERS, resend_confirmation_email: { success: true, results: [] } };
    others = () => { throw new Error('unexpected fetch'); };
    console.error = () => {};
    globalThis.fetch = async (url, init = {}) => {
        const target = String(url);
        if (target === 'https://oauth2.googleapis.com/token') return new Response('{"access_token":"owner-token"}');
        if (!target.startsWith(GAS_URL)) return others(target, init);
        if (init.method === 'POST') {
            const body = JSON.parse(init.body);
            posted.push(body);
            const known = !oldGas || body.action === 'resend_confirmation_email';
            return new Response(JSON.stringify(known ? replies[body.action] : OLD_GAS_REPLY(body.action)));
        }
        const params = Object.fromEntries(new URL(target).searchParams);
        gotten.push(params);
        return new Response(JSON.stringify(replies[params.action]));
    };
});
afterEach(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
});

const makeEnv = (overrides = {}) => ({
    ADMIN_PASSWORD: 'pw', GAS_URL, GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
    TICKETS_DB: connectedD1(), ...overrides
});
async function admin(path, { method = 'GET', body, password = 'pw', env = makeEnv() } = {}) {
    const res = await worker.fetch(new Request(`https://worker.example/api/admin/${path}`, {
        method,
        headers: { 'Authorization': `Bearer ${btoa(password)}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    }), env, {});
    return { status: res.status, data: await res.json() };
}

test('管理画面の認証がなければ断り、GASへは何も送らない', async () => {
    for (const path of ['exhibitors?spreadsheetId=EVENT', 'image-folders']) {
        assert.equal((await admin(path, { password: 'wrong' })).status, 401);
    }
    const resend = await admin('resend-confirmation', { method: 'POST', password: 'wrong', body: { rowIds: [1] } });
    assert.equal(resend.status, 401);
    assert.deepEqual([posted, gotten], [[], []]);
});

test('出展者一覧・フォルダ一覧・メール再送は、所有アカウントのトークンを添えてPOSTする', async () => {
    assert.deepEqual((await admin('exhibitors?spreadsheetId=EVENT')).data, EXHIBITORS);
    assert.deepEqual((await admin('image-folders')).data, FOLDERS);
    await admin('resend-confirmation', { method: 'POST', body: { spreadsheetId: 'EVENT', rowIds: [1], testEmail: '' } });

    assert.deepEqual(posted, [
        { action: 'get_exhibitors', spreadsheetId: 'EVENT', accessToken: 'owner-token' },
        { action: 'list_image_folders', accessToken: 'owner-token' },
        { action: 'resend_confirmation_email', accessToken: 'owner-token', spreadsheetId: 'EVENT', rowIds: [1], testEmail: '' }
    ]);
    assert.deepEqual(gotten, [], 'トークンの要る読み取りにGETを使わない');
});

test('GASがまだ古い間は、以前と同じGETで読む', async () => {
    oldGas = true;

    assert.deepEqual((await admin('exhibitors?spreadsheetId=EVENT')).data, EXHIBITORS);
    assert.deepEqual((await admin('image-folders')).data, FOLDERS);
    assert.deepEqual(gotten, [
        { action: 'get_exhibitors', spreadsheetId: 'EVENT' },
        { action: 'list_image_folders' }
    ], 'URLはログに残るので、トークンは載せない');
});

test('GASがトークンを断ったときは、GETでやり直さず理由を返す', async () => {
    replies.get_exhibitors = { success: false, error: 'Googleアカウントの認証を確認できませんでした。' };

    assert.match((await admin('exhibitors')).data.error, /認証を確認できませんでした/);
    assert.deepEqual(gotten, []);
});

test('Googleアカウントが未連携なら、連携を案内してGASへは送らない', async () => {
    const { data } = await admin('exhibitors', { env: makeEnv({ TICKETS_DB: fakeD1() }) });

    assert.match(data.error, /未連携/);
    assert.deepEqual([posted, gotten], [[], []]);
});

test('SNS投稿: JPEGへの変換も、所有アカウントのトークンを添えて頼む', async () => {
    replies.get_image_jpeg = { success: true, base64: btoa('jpeg') };
    const mirrored = [];
    others = (target) => {
        // DriveはPNGしか返さない。Instagramへの投稿そのものは、ここでは見ない
        if (/googleusercontent|drive\.google/.test(target)) return new Response('png', { headers: { 'Content-Type': 'image/png' } });
        return new Response('{"error":{"message":"stub"}}', { status: 400 });
    };
    const bucket = fakeR2();
    const env = makeEnv({
        R2_PUBLIC_URL: 'https://r2.example', IG_USER_ID: 'ig', FB_PAGE_ID: 'fb', FB_PAGE_ACCESS_TOKEN: 't',
        R2_BUCKET: { ...bucket, put: async (key, _body, options) => { mirrored.push(options.httpMetadata.contentType); } }
    });

    await admin('social/post', {
        method: 'POST', env,
        body: { items: [{ exhibitorName: '花', imageFileId: 'FILE', captions: { instagram: '本文' } }], platforms: ['instagram'] }
    });

    assert.deepEqual(posted, [{ action: 'get_image_jpeg', fileId: 'FILE', accessToken: 'owner-token' }]);
    assert.equal(mirrored[0], 'image/jpeg', '変換したJPEGが使われる');
});
