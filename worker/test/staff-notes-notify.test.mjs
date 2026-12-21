/**
 * 備考欄に書き込みのある申込を、運営のLINEグループへ知らせる。
 *
 * 実行: node --test worker/test/staff-notes-notify.test.mjs
 *
 * 送るのはイベントの公式LINEとは別の運営用ボット（LINEおまとめボット君）。
 * 本人への申込完了LINEとは、トークン（送り主）も送り先も別になる。
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { buildStaffNotesNotification } from '../src/index.js';

const env = {
    GAS_URL: 'https://script.google.com/macros/s/TEST/exec',
    LINE_CHANNEL_ACCESS_TOKEN: 'event-token',
    STAFF_LINE_BOT_TOKEN: 'staff-bot-token',
    STAFF_LINE_GROUP_ID: 'C0123456789abcdef',
};
const realFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = realFetch;
});

function submitRequest(fields = {}) {
    const form = new FormData();
    const values = {
        name: '山田 花子',
        email: 'hanako@example.com',
        phoneNumber: '090-1234-5678',
        exhibitorName: 'ヒーリングサロン花',
        boothName: '壁側1テーブル（標準2名）',
        lineUserId: 'U123',
        notes: '搬入は何時からできますか？',
        ...fields,
    };
    Object.entries(values).forEach(([key, value]) => form.append(key, value));
    return new Request('https://worker.example/', { method: 'POST', body: form });
}

// GASとLINEのAPIを差し替え、LINEへ送った内容とトークンを記録する
function stubFetch(gasResult, { staffStatus = 200 } = {}) {
    const pushed = [];
    globalThis.fetch = async (url, init = {}) => {
        const target = String(url);
        if (target.startsWith(env.GAS_URL)) {
            return new Response(JSON.stringify(gasResult));
        }
        if (target === 'https://api.line.me/v2/bot/message/push') {
            const body = JSON.parse(init.body);
            pushed.push({ token: init.headers.Authorization, body });
            if (body.to === env.STAFF_LINE_GROUP_ID && staffStatus !== 200) {
                return new Response('{"message":"error"}', { status: staffStatus });
            }
            return new Response('{}');
        }
        throw new Error(`想定外の通信: ${target}`);
    };
    return pushed;
}

const toGroup = pushed => pushed.filter(p => p.body.to === env.STAFF_LINE_GROUP_ID);

test('備考があれば、運営用ボットのトークンで運営グループへ送る（本人への通知とは別）', async () => {
    const pushed = stubFetch({ success: true, lineMessage: '山田 花子 様' });

    const res = await worker.fetch(submitRequest(), env, {});
    const body = await res.json();

    assert.equal(body.success, true);
    assert.equal(pushed.length, 2);

    const toUser = pushed.find(p => p.body.to === 'U123');
    assert.equal(toUser.token, 'Bearer event-token');

    const [group] = toGroup(pushed);
    assert.equal(group.token, 'Bearer staff-bot-token');
    assert.equal(group.body.messages.length, 1);
    assert.equal(group.body.messages[0].type, 'text');
    assert.match(group.body.messages[0].text, /搬入は何時からできますか？/);
    assert.match(group.body.messages[0].text, /出展名：ヒーリングサロン花/);
});

test('備考が空（空白だけを含む）なら運営グループへは送らない', async () => {
    const pushed = stubFetch({ success: true, lineMessage: '山田 花子 様' });

    await worker.fetch(submitRequest({ notes: '  \n ' }), env, {});

    assert.equal(toGroup(pushed).length, 0);
    assert.equal(pushed.length, 1);
});

test('LINE連携していない申込でも、備考があれば運営グループへ送る', async () => {
    const pushed = stubFetch({ success: true, lineMessage: '山田 花子 様' });

    await worker.fetch(submitRequest({ lineUserId: '' }), env, {});

    assert.equal(pushed.length, 1);
    assert.equal(toGroup(pushed).length, 1);
});

test('トークンかグループIDが未設定なら送らない（申込は成功）', async () => {
    for (const missing of ['STAFF_LINE_BOT_TOKEN', 'STAFF_LINE_GROUP_ID']) {
        const pushed = stubFetch({ success: true, lineMessage: '山田 花子 様' });
        const partialEnv = { ...env, [missing]: '' };

        const res = await worker.fetch(submitRequest(), partialEnv, {});
        const body = await res.json();

        assert.equal(body.success, true, `${missing} が未設定でも申込は成功する`);
        assert.equal(pushed.length, 1, `${missing} が未設定なら本人への通知だけ`);
        assert.equal(pushed[0].body.to, 'U123');
    }
});

test('GASが受け付けなかった申込は、運営グループへも送らない', async () => {
    const pushed = stubFetch({ success: false, error: 'エラー' });

    await worker.fetch(submitRequest(), env, {});

    assert.equal(pushed.length, 0);
});

test('運営グループへの送信に失敗しても、申込は成功として返す', async () => {
    const pushed = stubFetch({ success: true, lineMessage: '山田 花子 様' }, { staffStatus: 400 });

    const res = await worker.fetch(submitRequest(), env, {});
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    // 再送しても直らない失敗なので1回だけ
    assert.equal(toGroup(pushed).length, 1);
});

test('本文: 返事に必要な連絡先と備考の全文が入る', () => {
    const text = buildStaffNotesNotification({
        name: '山田 花子',
        email: 'hanako@example.com',
        phoneNumber: '090-1234-5678',
        exhibitorName: 'ヒーリング\nサロン花',
        boothName: '壁側1テーブル（標準2名）',
        notes: '  搬入は何時から？\n椅子は追加できますか？  ',
    });

    assert.equal(text, [
        '【申込の備考欄に書き込みがありました】',
        '出展名：ヒーリング サロン花',
        'お名前：山田 花子',
        'ブース：壁側1テーブル（標準2名）',
        'メール：hanako@example.com',
        '電話：090-1234-5678',
        '',
        '▼ 備考',
        '搬入は何時から？\n椅子は追加できますか？',
    ].join('\n'));
});

test('本文: キャンセル待ちの申込は見出しで分かる。未入力の項目は「-」', () => {
    const text = buildStaffNotesNotification({ notes: '質問です', waitlist: '1' });

    assert.match(text, /^【申込の備考欄に書き込みがありました（キャンセル待ち）】/);
    assert.match(text, /\nお名前：-\n/);
});

test('本文: 備考が空なら空文字（送らない）', () => {
    assert.equal(buildStaffNotesNotification({ notes: '' }), '');
    assert.equal(buildStaffNotesNotification({ notes: ' \n ' }), '');
    assert.equal(buildStaffNotesNotification({}), '');
});

test('本文: LINEの上限（5000文字）を超える備考は切り詰める', () => {
    const text = buildStaffNotesNotification({ name: '山田', notes: 'あ'.repeat(6000) });

    assert.equal(text.length, 5000);
    assert.ok(text.endsWith('…'));
});
