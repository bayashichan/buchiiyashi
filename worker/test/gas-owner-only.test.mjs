/**
 * 認証なしのGAS呼び出しで、出展者の氏名・連絡先が返らないこと（GAS: gas/code.gs）。
 *
 * 実行: node --test worker/test/gas-owner-only.test.mjs
 *
 * GASのURLは公開リポジトリに載っていて誰でも呼べる。個人情報を扱う操作は、所有アカウント本人の
 * トークンが添えられているときだけ応じ、それ以外はシートにもDriveにも触らずに断ることを確かめる。
 *
 * GAS は Worker のテスト基盤の対象外なので、code.gs を vm で読み込み、Googleのサービスを最小のスタブに差し替える。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../../gas/code.gs', import.meta.url), 'utf8');

const NAME = '山田花子';
const EMAIL = 'hanako@example.com';
const PHOTO_ID = 'photo-file-id-of-hanako';
const SHEET = [
    ['座席番号', '申込日時', '氏名', 'メールアドレス', '電話番号', '住所', '出展名', '出展メニュー', '出展ブース', '自己紹介', 'プロフィール写真', '事前予約'],
    ['A-1', '2026/10/01 12:00:00', NAME, EMAIL, '090-0000-0000', '東京都台東区', '花の店', '占い', '内側半テーブル（標準1名）', 'はじめまして', `https://lh3.googleusercontent.com/d/${PHOTO_ID}`, '可']
];
const PERSONAL = [NAME, EMAIL, PHOTO_ID, '090-0000-0000', '東京都台東区'];

/** Googleのサービス一式のスタブ。touched に、触られたサービスを記録する */
function loadGas() {
    const touched = [];
    const sheet = {
        getLastRow: () => SHEET.length,
        getLastColumn: () => SHEET[0].length,
        getDataRange: () => ({
            getValues: () => SHEET.map(r => [...r]),
            getDisplayValues: () => SHEET.map(r => [...r])
        }),
        getRange: (row, col, numRows = 1, numCols = 1) => ({
            getValues: () => SHEET.slice(row - 1, row - 1 + numRows).map(r => r.slice(col - 1, col - 1 + numCols))
        })
    };
    const iterate = (items) => {
        const rest = [...items];
        return { hasNext: () => rest.length > 0, next: () => rest.shift() };
    };
    // 申込時の写真が入ったフォルダ。ファイル名は「氏名.jpg」
    const photo = {
        getId: () => PHOTO_ID,
        getName: () => `${NAME}.jpg`,
        getMimeType: () => 'image/jpeg',
        getBlob: () => ({ getContentType: () => 'image/jpeg', getBytes: () => [1, 2, 3] })
    };
    const folder = {
        getId: () => 'event-folder',
        getName: () => '第7回',
        getLastUpdated: () => new Date(0),
        getFiles: () => iterate([photo]),
        getFolders: () => iterate([folder]),
        getSharingAccess: () => 'PRIVATE',
        setSharing: () => { touched.push('Drive共有'); }
    };

    const gas = vm.createContext({
        console: { log() {}, error() {}, warn() {} },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: (text) => ({ setMimeType: () => ({ getContent: () => text }) })
        },
        SpreadsheetApp: {
            openById: () => { touched.push('シート'); return { getSheetByName: (name) => (name === '申込データ' ? sheet : null) }; }
        },
        DriveApp: {
            Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
            Permission: { VIEW: 'VIEW' },
            getFolderById: () => { touched.push('Drive'); return folder; },
            getFileById: () => { touched.push('Drive'); return photo; },
            getRootFolder: () => folder
        },
        MailApp: { getRemainingDailyQuota: () => 100, sendEmail: () => { touched.push('メール'); } },
        GmailApp: { sendEmail: () => { touched.push('メール'); } },
        CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
        Utilities: { base64Encode: () => 'BASE64', formatDate: () => '' },
        ScriptApp: { getScriptId: () => 'SCRIPT', getOAuthToken: () => 'script-token' },
        // Apps Script API。このプロジェクトを読めるのは所有アカウントのトークンだけ
        UrlFetchApp: {
            fetch: (url, options) => {
                assert.equal(url, 'https://script.googleapis.com/v1/projects/SCRIPT');
                const ok = options.headers.Authorization === 'Bearer owner';
                return { getResponseCode: () => (ok ? 200 : 403), getContentText: () => (ok ? '{}' : 'forbidden') };
            }
        }
    });
    vm.runInContext(SOURCE, gas, { filename: 'code.gs' });
    return { gas, touched };
}

const get = (gas, parameter) => gas.doGet({ parameter }).getContent();
const post = (gas, body) => gas.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } }).getContent();

function assertNoPersonalInfo(text, label) {
    PERSONAL.forEach(value => assert.ok(!text.includes(value), `${label}: 「${value}」が返っています`));
}

// 認証なしで試すときの、実在するIDをひととおり知っている相手の想定
const GUESSED = {
    spreadsheetId: 'EVENT', folderId: 'event-folder', fileId: PHOTO_ID, nocache: '1',
    rowIds: [1], testEmail: 'someone@example.net', keys: ['k'], emails: [EMAIL], subject: '件名', body: '本文',
    templateId: 'T', imageType: 'venue', exhibitorIds: []
};

test('GETの出展者一覧は、確認サイトに載せる項目だけを返す', () => {
    const { gas } = loadGas();
    const text = get(gas, { action: 'get_exhibitors', spreadsheetId: 'EVENT' });

    assertNoPersonalInfo(text, 'GET get_exhibitors');
    assert.deepEqual(JSON.parse(text), {
        success: true,
        exhibitors: [{
            id: 1, seatNumber: 'A-1', exhibitorName: '花の店', menuName: '占い', advanceReservation: '可',
            selfIntro: 'はじめまして', shortPR: '', snsLinks: [], specialtyGenres: ''
        }]
    });
});

test('Driveの中身を返す操作は、GETでは応じずDriveにも触らない', () => {
    for (const action of ['get_folder_images', 'list_image_folders', 'get_image_jpeg']) {
        const { gas, touched } = loadGas();
        const result = JSON.parse(get(gas, { ...GUESSED, action }));

        assert.ok(result.error, action);
        assert.deepEqual(touched, [], `${action}: 断る前に触っています`);
    }
});

test('トークンが無い・他人のトークンなら断り、シート・Drive・メールに触らない', () => {
    const actions = ['get_exhibitors', 'get_folder_images', 'list_image_folders', 'get_image_jpeg', 'resend_confirmation_email'];
    for (const action of actions) {
        for (const accessToken of [undefined, '', 'someone-else']) {
            const { gas, touched } = loadGas();
            const text = post(gas, { ...GUESSED, action, accessToken });

            assert.equal(JSON.parse(text).success, false, `${action} / ${accessToken}`);
            assertNoPersonalInfo(text, action);
            assert.deepEqual(touched, [], `${action} / ${accessToken}: 断る前に触っています`);
        }
    }
});

test('認証なしでは、どの action を呼んでも氏名・連絡先が返らない', () => {
    // code.gs で分岐しているものを拾うので、あとから足した action も対象になる
    const actions = [...new Set([...SOURCE.matchAll(/(?:action === |case )'([a-z_]+)'/g)].map(m => m[1]))];
    assert.ok(actions.includes('get_exhibitors') && actions.includes('send_custom_email') && actions.includes('generate_batch_images'));

    for (const action of actions) {
        const { gas, touched } = loadGas();
        assertNoPersonalInfo(get(gas, { ...GUESSED, action }), `GET ${action}`);
        assertNoPersonalInfo(post(gas, { ...GUESSED, action }), `POST ${action}`);
        assert.ok(!touched.includes('メール'), `${action}: メールを送っています`);
    }
});

test('所有アカウントのトークンがあれば、管理画面に必要なものが返る', () => {
    const { gas } = loadGas();
    const read = (body) => JSON.parse(post(gas, { ...body, accessToken: 'owner' }));

    const list = read({ action: 'get_exhibitors', spreadsheetId: 'EVENT' });
    assert.equal(list.success, true);
    assert.equal(list.parallelImages, true);
    assert.deepEqual([list.exhibitors[0].name, list.exhibitors[0].email], [NAME, EMAIL]);
    assert.ok(list.exhibitors[0].photoUrl.includes(PHOTO_ID));

    assert.deepEqual(read({ action: 'get_folder_images', folderId: 'event-folder' }).images, { [NAME]: PHOTO_ID });
    assert.equal(read({ action: 'list_image_folders' }).folders[0].name, '第7回');
    assert.equal(read({ action: 'get_image_jpeg', fileId: PHOTO_ID }).base64, 'BASE64');
});
