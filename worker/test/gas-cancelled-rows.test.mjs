/**
 * キャンセルした方の行（GAS: gas/code.gs）の扱い。
 *
 * 実行: node --test worker/test/gas-cancelled-rows.test.mjs
 *
 * 「申込データ」のA列（座席番号）に「キャンセル」と入っていて、かつ赤く塗られている行は、
 * ワークショップの枠・ブースの定員に数えず、出展者一覧にも出さない。
 * 文字だけ・赤だけの行は、これまでどおり有効な申込として扱う。
 *
 * GAS は Worker のテスト基盤の対象外なので、code.gs を vm で読み込み、
 * スプレッドシートだけを最小のスタブに差し替えて確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../../gas/code.gs', import.meta.url), 'utf8');

const HEADERS = ['座席番号', '申込日時', '氏名', '出展名', '出展ブース', 'ワークショップ時間帯'];
const WHITE = '#ffffff';
const RED = '#ff0000';

/**
 * 「申込データ」1枚分のスタブ。rows の先頭は見出し行。
 * backgrounds は rows と同じ並びで、A列の背景色だけを持つ（無ければ白）。
 */
function fakeSheet(rows, backgrounds = [], { failBackgrounds = false } = {}) {
    const bgOf = (rowIndex) => backgrounds[rowIndex] || WHITE;
    return {
        getLastRow: () => rows.length,
        getLastColumn: () => HEADERS.length,
        getDataRange: () => ({ getValues: () => rows.map(r => [...r]) }),
        getRange(row, col, numRows = 1, numCols = 1) {
            const pick = (read) => Array.from({ length: numRows }, (_, i) =>
                Array.from({ length: numCols }, (_, j) => read(row - 1 + i, col - 1 + j)));
            return {
                getValues: () => pick((r, c) => (rows[r] && rows[r][c] !== undefined ? rows[r][c] : '')),
                getBackgrounds: () => {
                    if (failBackgrounds) throw new Error('背景色を読めません');
                    return pick((r, c) => (c === 0 ? bgOf(r) : WHITE));
                }
            };
        }
    };
}

// code.gs を読み込み、「申込データ」シートだけを差し替えた実行環境を返す
function loadGas(sheet) {
    const warnings = [];
    const context = vm.createContext({
        console: { log() {}, error() {}, warn: (...args) => warnings.push(args.join(' ')) },
        SpreadsheetApp: {
            openById: () => ({ getSheetByName: (name) => (name === '申込データ' ? sheet : null) })
        }
    });
    vm.runInContext(SOURCE, context, { filename: 'code.gs' });
    return { gas: context, warnings };
}

const row = (seat, name, booth, slot = '') => [seat, '2026-11-01', `${name}の代表`, name, booth, slot];

// vm の中で作られた配列・オブジェクトは、テスト側の Array / Object とプロトタイプが違い deepStrictEqual が通らない。値だけの形にして比べる
const plain = (value) => JSON.parse(JSON.stringify(value));

test('isRedBackground: 純赤・濃い赤・中くらいの赤は赤、薄いピンク・オレンジ・黄色・白は赤ではない', () => {
    const { gas } = loadGas(null);

    ['#ff0000', '#FF0000', '#cc0000', '#990000', '#e06666'].forEach(color => {
        assert.equal(gas.isRedBackground(color), true, `${color} は赤`);
    });
    ['#ffffff', '#fff4cc', '#f4cccc', '#ea9999', '#ff9900', '#ff00ff', '#000000', '', null, undefined, 'red'].forEach(color => {
        assert.equal(gas.isRedBackground(color), false, `${color} は赤ではない`);
    });
});

test('isCancelledSeatCell: 「キャンセル」を含み、かつ赤いときだけキャンセル', () => {
    const { gas } = loadGas(null);

    assert.equal(gas.isCancelledSeatCell('キャンセル', RED), true);
    assert.equal(gas.isCancelledSeatCell('キャンセル（11/20）', '#cc0000'), true, '日付などが付いていてもよい');
    assert.equal(gas.isCancelledSeatCell('キャンセル', WHITE), false, '文字だけ');
    assert.equal(gas.isCancelledSeatCell('A-12', RED), false, '赤だけ');
    assert.equal(gas.isCancelledSeatCell('', RED), false);
    assert.equal(gas.isCancelledSeatCell(undefined, RED), false);
    assert.equal(gas.isCancelledSeatCell('キャンセル', '#fff4cc'), false, '黄色は赤ではない');
    assert.equal(gas.isCancelledSeatCell('キャンセル', '#f4cccc'), false, '薄いピンクは赤ではない');
});

test('本番と同じ状況: 11:00と14:00は有効、12:30のキャンセル行だけ枠が空く', () => {
    const rows = [
        HEADERS,
        row('', 'Lyceenne', '内側半テーブル', '11:00〜12:30'),
        row('キャンセル', 'エーミーズ', '内側半テーブル', '12:30〜14:00'),
        // 事務局が時間帯の列に手で書いたメモ（先頭が時刻なので予約として数える）
        row('', 'SunnyBeauty', '内側物販半テーブル', '14:00~15:30予約 入金済み 11/25あこ'),
    ];
    const { gas } = loadGas(fakeSheet(rows, [WHITE, WHITE, RED, WHITE]));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {
        '11:00': ['Lyceenne'],
        '14:00': ['SunnyBeauty']
    });
    assert.equal(gas.isWorkshopSlotTaken('sid', '11:00'), true);
    assert.equal(gas.isWorkshopSlotTaken('sid', '12:30'), false, 'キャンセル行の枠は空く');
    assert.equal(gas.isWorkshopSlotTaken('sid', '14:00'), true);
});

test('キャンセルの文字だけ・赤だけの行は、これまでどおり枠・定員に数える', () => {
    const rows = [
        HEADERS,
        row('キャンセル', 'A店', 'ブースX', '11:00〜12:30'),   // 文字だけ（白）
        row('', 'B店', 'ブースX', '12:30〜14:00'),            // 赤だけ（文字なし）
        row('キャンセル', 'C店', 'ブースY', '14:00〜15:30'),   // 黄色
        row('キャンセル', 'D店', 'ブースY', ''),               // 薄いピンク
    ];
    const { gas } = loadGas(fakeSheet(rows, [WHITE, WHITE, RED, '#fff4cc', '#f4cccc']));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {
        '11:00': ['A店'],
        '12:30': ['B店'],
        '14:00': ['C店']
    });
    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), { ブースX: 2, ブースY: 2 });
});

test('countApplicationsByBooth: キャンセル行はブースの定員に数えない', () => {
    const rows = [
        HEADERS,
        row('', 'A店', 'ブースX'),
        row('キャンセル', 'B店', 'ブースX'),
        row('キャンセル', 'C店', 'ブースY'),
        row('', 'D店', 'ブースY'),
    ];
    const { gas } = loadGas(fakeSheet(rows, [WHITE, WHITE, RED, '#cc0000', WHITE]));

    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), { ブースX: 1, ブースY: 1 });
});

test('getExhibitorList: キャンセル行は一覧に出さず、id は行インデックスのまま', () => {
    const rows = [
        HEADERS,
        row('', 'A店', 'ブースX'),          // id 1
        row('キャンセル', 'B店', 'ブースX'), // 除く（id 2）
        row('B-3', 'C店', 'ブースY'),        // id 3
        row('キャンセル', 'D店', 'ブースY'), // 白のまま → 残る（id 4）
    ];
    const { gas } = loadGas(fakeSheet(rows, [WHITE, WHITE, RED, WHITE, WHITE]));

    const result = gas.getExhibitorList('sid');
    assert.equal(result.success, true);
    assert.deepEqual(plain(result.exhibitors.map(e => [e.id, e.exhibitorName])), [[1, 'A店'], [3, 'C店'], [4, 'D店']]);
});

test('背景色を読めなかったときは、すべて有効な申込として扱う（枠を空けすぎない）', () => {
    const rows = [
        HEADERS,
        row('キャンセル', 'A店', 'ブースX', '11:00〜12:30'),
    ];
    const { gas, warnings } = loadGas(fakeSheet(rows, [WHITE, RED], { failBackgrounds: true }));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), { '11:00': ['A店'] });
    assert.equal(warnings.length > 0, true, '警告を残す');
});

test('申込が1件もないシートでも落ちない', () => {
    const { gas } = loadGas(fakeSheet([HEADERS]));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {});
    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), {});
    assert.deepEqual(plain(gas.getExhibitorList('sid').exhibitors), []);
});
