/**
 * 座席配置との連携（GAS: gas/code.gs）。
 *
 * 実行: node --test worker/test/gas-seating.test.mjs
 *
 * 座席配置に個人情報を渡さないこと、書き込みがキャンセル行や
 * 確認後に直された行を上書きしないことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../../gas/code.gs', import.meta.url), 'utf8');

const HEADERS = [
    '座席番号', '申込日時', '氏名', 'メールアドレス', '電話番号', '出展カテゴリ', '出展名', '出展メニュー', '出展ブース',
    'ボディーブース持ち込み物品', '参加人数追加オプション', 'コンセント', '椅子追加', '住所', '備考・質問', 'スタッフメモ', 'LINEユーザーID'
];

const applicant = (seat, name, overrides = {}) => {
    const values = {
        '座席番号': seat, '申込日時': `2026-11-01 10:00 ${name}`, '氏名': `${name}の本名`, 'メールアドレス': `${name}@example.com`,
        '電話番号': '09012345678', '出展カテゴリ': '物販', '出展名': name, '出展ブース': '内側半テーブル（標準1名）',
        '参加人数追加オプション': 0, 'コンセント': 'なし', '椅子追加': 0, '住所': '東京都のどこか',
        '備考・質問': '', 'スタッフメモ': '', 'LINEユーザーID': 'U1234567890', ...overrides
    };
    return HEADERS.map(h => values[h] ?? '');
};

function fakeSheet(rows) {
    const formats = {};
    return {
        rows, formats,
        getLastRow: () => rows.length,
        getLastColumn: () => HEADERS.length,
        getDataRange: () => ({ getValues: () => rows.map(r => [...r]) }),
        getRange(row, col) {
            const range = {
                setNumberFormat(format) { formats[`${row}:${col}`] = format; return range; },
                setValue(value) { rows[row - 1][col - 1] = value; return range; }
            };
            return range;
        }
    };
}

function loadGas(sheet, { tokenOk = true } = {}) {
    const context = vm.createContext({
        console: { log() {}, error() {}, warn() {} },
        SpreadsheetApp: { openById: () => ({ getSheetByName: name => (name === '申込データ' ? sheet : null) }) },
        Utilities: {
            DigestAlgorithm: { SHA_256: 'sha256' },
            Charset: { UTF_8: 'utf8' },
            // GASは符号付きバイト（-128〜127）の配列を返す
            computeDigest: (_, text) => [...new Int8Array(createHash('sha256').update(text, 'utf8').digest())]
        },
        ScriptApp: { getScriptId: () => 'script' },
        LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: text => ({ text, setMimeType() { return this; } })
        },
        UrlFetchApp: {
            fetch: () => ({ getResponseCode: () => (tokenOk ? 200 : 401), getContentText: () => '{}' })
        }
    });
    vm.runInContext(SOURCE, context, { filename: 'code.gs' });
    return context;
}

const post = (gas, body) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body), type: 'application/json' }, parameter: {} }).text);
const read = (gas, extra = {}) => post(gas, { action: 'get_seating_applicants', accessToken: 'owner', spreadsheetId: 'sid', ...extra });
const write = (gas, entries) => post(gas, { action: 'write_seat_numbers', accessToken: 'owner', spreadsheetId: 'sid', entries });

test('出展者データ: 配置に使う項目だけを返し、氏名・連絡先・住所は渡さない', () => {
    const gas = loadGas(fakeSheet([
        HEADERS,
        applicant('A-1', 'ひかり堂', { 'コンセント': 'あり', '椅子追加': 2, '参加人数追加オプション': 1, 'スタッフメモ': '入口近く', '備考・質問': '隣は月の店で', '出展メニュー': '手相 10分' }),
        applicant('キャンセル', 'やめた店'),
    ]));

    const { success, applicants } = read(gas);
    assert.equal(success, true);
    assert.equal(applicants.length, 1, 'キャンセルした方は含めない');
    const { key, ...rest } = applicants[0];
    assert.match(key, /^[0-9a-f]{20}$/);
    assert.deepEqual(rest, {
        seatNumber: 'A-1', exhibitorName: 'ひかり堂', category: '物販', boothName: '内側半テーブル（標準1名）',
        power: true, extraChairs: 2, extraStaff: 1, equipment: '', staffNote: '入口近く', remarks: '隣は月の店で',
        menuName: '手相 10分', mentions: []
    });
    const text = JSON.stringify(applicants);
    for (const secret of ['本名', '@example.com', '09012345678', '東京都', 'U1234567890']) {
        assert.ok(!text.includes(secret), `${secret} が含まれている`);
    }
});

test('出展者データ: 備考に氏名で書かれた相手は、氏名を渡さずに、どの申込の方かだけを返す', () => {
    const rows = [
        applicant('', '月の店', { '氏名': '見本　花子' }),
        applicant('', '星の店', { '氏名': '例山 太郎', '備考・質問': '席は見本花子さんの隣を希望します' }),
        applicant('', '森の店', { '氏名': '林 一郎', 'スタッフメモ': '例山さんと離す。小林さんは別の催しの方' }),
        applicant('', '海の店', { '氏名': '同姓 一子', '備考・質問': '同姓さん、同姓 二子さんの近くで' }),
        applicant('', '空の店', { '氏名': '同姓 二子', '備考・質問': '見本花子さんの紹介で申し込みました' }),
        applicant('キャンセル', 'やめた店', { '氏名': '欠席 三郎' }),
        applicant('', '山の店', { '氏名': '記号(仮) 四郎', '備考・質問': '欠席三郎さんと同じテーブルで' }),
    ];
    const { applicants } = read(loadGas(fakeSheet([HEADERS, ...rows])));
    const name = new Map(applicants.map(a => [a.key, a.exhibitorName]));
    const got = Object.fromEntries(applicants.map(a => [a.exhibitorName, a.mentions.map(m => [name.get(m.key), m.field, m.at])]));
    assert.deepEqual(got, {
        '月の店': [],
        '星の店': [['月の店', 'remarks', 2]],
        '森の店': [['星の店', 'staffNote', 0]],
        '海の店': [['空の店', 'remarks', 5]],
        '空の店': [], // 席の話ではない
        '山の店': [], // 相手がキャンセルしている
    });
    // 本人が書いた文章のほかに、氏名は出てこない
    const outside = JSON.stringify(applicants.map(({ remarks, staffNote, ...rest }) => rest));
    for (const secret of ['見本', '例山', '林', '同姓', '欠席', '記号']) assert.ok(!outside.includes(secret), secret);
});

test('認証: 所有者のトークンが無い・無効なら、読み取りも書き込みも断る', () => {
    const sheet = fakeSheet([HEADERS, applicant('', 'A店')]);
    const noToken = read(loadGas(sheet), { accessToken: undefined });
    assert.equal(noToken.success, false);
    assert.equal(noToken.applicants, undefined);

    const bad = loadGas(sheet, { tokenOk: false });
    assert.equal(read(bad).applicants, undefined);
    const result = write(bad, [{ key: 'x', seatNumber: 'A-1', expected: '' }]);
    assert.notEqual(result.success, true);
    assert.equal(sheet.rows[1][0], '');
});

test('キーは行を並べ替えても同じ人を指す。同じ日時・アドレスの行は区別する', () => {
    const a = applicant('', 'A店'), b = applicant('', 'B店');
    const keysOf = rows => Object.fromEntries(read(loadGas(fakeSheet([HEADERS, ...rows]))).applicants.map(x => [x.exhibitorName, x.key]));
    assert.deepEqual(keysOf([[...a], [...b]]), keysOf([[...b], [...a]]));

    const twin = applicant('', 'A店2号', { '申込日時': a[1], 'メールアドレス': a[3] });
    const keys = read(loadGas(fakeSheet([HEADERS, a, twin]))).applicants.map(x => x.key);
    assert.equal(new Set(keys).size, 2);
});

test('書き込み: 座席番号だけを文字列として入れる', () => {
    const sheet = fakeSheet([HEADERS, applicant('', 'A店'), applicant('B-9', 'B店')]);
    const gas = loadGas(sheet);
    const [a, b] = read(gas).applicants;
    const before = sheet.rows.map(r => r.slice(1));

    const result = write(gas, [
        { key: a.key, seatNumber: '1-2', expected: '' },
        { key: b.key, seatNumber: '', expected: 'B-9' },
    ]);
    assert.deepEqual(result, { success: true, written: 2, skipped: [] });
    assert.equal(sheet.rows[1][0], '1-2');
    assert.equal(sheet.rows[2][0], '');
    assert.equal(sheet.formats['2:1'], '@', '日付に変わらないよう書式なしテキストにする');
    assert.deepEqual(sheet.rows.map(r => r.slice(1)), before, 'ほかの列は変えない');
});

test('書き込み: キャンセル行・確認後に直された行・見つからない人は飛ばして知らせる', () => {
    const sheet = fakeSheet([HEADERS, applicant('', 'A店'), applicant('', 'B店'), applicant('', 'C店')]);
    const gas = loadGas(sheet);
    const [a, b, c] = read(gas).applicants;
    sheet.rows[1][0] = 'キャンセル（12/1）';
    sheet.rows[2][0] = 'Z-1';

    const result = write(gas, [
        { key: a.key, seatNumber: 'A-1', expected: '' },
        { key: b.key, seatNumber: 'A-2', expected: '' },
        { key: c.key, seatNumber: 'A-3', expected: '' },
        { key: 'nobody', seatNumber: 'A-4', expected: '', exhibitorName: '幻の店' },
    ]);
    assert.equal(result.written, 1);
    assert.deepEqual(result.skipped.map(s => s.exhibitorName), ['A店', 'B店', '幻の店']);
    assert.deepEqual(sheet.rows.slice(1).map(r => r[0]), ['キャンセル（12/1）', 'Z-1', 'A-3']);
});
