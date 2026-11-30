/**
 * キャンセルした方の行（GAS: gas/code.gs）の扱い。
 *
 * 実行: node --test worker/test/gas-cancelled-rows.test.mjs
 *
 * 「申込データ」のA列（座席番号）に「キャンセル」と入っている行は、行の色に関係なく、
 * ワークショップの枠・ブースの定員に数えず、出展者一覧にも出さない。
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

/**
 * 「申込データ」1枚分のスタブ。rows の先頭は見出し行。
 * 行の色は見ない決まりなので、背景色を読もうとしたら失敗させる。
 */
function fakeSheet(rows) {
    return {
        getLastRow: () => rows.length,
        getLastColumn: () => HEADERS.length,
        getDataRange: () => ({ getValues: () => rows.map(r => [...r]) }),
        getRange(row, col, numRows = 1, numCols = 1) {
            return {
                getValues: () => Array.from({ length: numRows }, (_, i) =>
                    Array.from({ length: numCols }, (_, j) => {
                        const cell = rows[row - 1 + i] && rows[row - 1 + i][col - 1 + j];
                        return cell === undefined ? '' : cell;
                    })),
                getBackgrounds: () => { throw new Error('行の背景色は読まない決まりです'); }
            };
        }
    };
}

// code.gs を読み込み、「申込データ」シートだけを差し替えた実行環境を返す
function loadGas(sheet) {
    const context = vm.createContext({
        console: { log() {}, error() {}, warn() {} },
        SpreadsheetApp: {
            openById: () => ({ getSheetByName: (name) => (name === '申込データ' ? sheet : null) })
        }
    });
    vm.runInContext(SOURCE, context, { filename: 'code.gs' });
    return context;
}

const row = (seat, name, booth, slot = '') => [seat, '2026-11-01', `${name}の代表`, name, booth, slot];

// vm の中で作られた配列・オブジェクトは、テスト側の Array / Object とプロトタイプが違い deepStrictEqual が通らない。値だけの形にして比べる
const plain = (value) => JSON.parse(JSON.stringify(value));

test('isCancelledSeatCell: A列に「キャンセル」を含むときだけキャンセル', () => {
    const gas = loadGas(null);

    assert.equal(gas.isCancelledSeatCell('キャンセル'), true);
    assert.equal(gas.isCancelledSeatCell('キャンセル（11/20）'), true, '日付などが続いてもよい');
    assert.equal(gas.isCancelledSeatCell('11/20 キャンセル'), true, '文字が前にあってもよい');
    assert.equal(gas.isCancelledSeatCell('A-12'), false, '座席番号');
    assert.equal(gas.isCancelledSeatCell(12), false, '数字だけの座席番号');
    assert.equal(gas.isCancelledSeatCell(''), false);
    assert.equal(gas.isCancelledSeatCell(undefined), false);
    assert.equal(gas.isCancelledSeatCell(null), false);
});

test('本番と同じ状況: 11:00と14:00は有効、12:30のキャンセル行だけ枠が空く', () => {
    const gas = loadGas(fakeSheet([
        HEADERS,
        row('', 'Lyceenne', '内側半テーブル', '11:00〜12:30'),
        row('キャンセル', 'エーミーズ', '内側半テーブル', '12:30〜14:00'),
        // 事務局が時間帯の列に手で書いたメモ（先頭が時刻なので予約として数える）
        row('', 'SunnyBeauty', '内側物販半テーブル', '14:00~15:30予約 入金済み 11/25あこ'),
    ]));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {
        '11:00': ['Lyceenne'],
        '14:00': ['SunnyBeauty']
    });
    assert.equal(gas.isWorkshopSlotTaken('sid', '11:00'), true);
    assert.equal(gas.isWorkshopSlotTaken('sid', '12:30'), false, 'キャンセル行の枠は空く');
    assert.equal(gas.isWorkshopSlotTaken('sid', '14:00'), true);
});

test('A列が「キャンセル」でなければ（座席番号や空欄）、これまでどおり枠・定員に数える', () => {
    const gas = loadGas(fakeSheet([
        HEADERS,
        row('A-1', 'A店', 'ブースX', '11:00〜12:30'),
        row('', 'B店', 'ブースX', '12:30〜14:00'),
        row(12, 'C店', 'ブースY', '14:00〜15:30'),
        row('B-3', 'D店', 'ブースY', ''),
    ]));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {
        '11:00': ['A店'],
        '12:30': ['B店'],
        '14:00': ['C店']
    });
    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), { ブースX: 2, ブースY: 2 });
});

test('countApplicationsByBooth: キャンセル行はブースの定員に数えない', () => {
    const gas = loadGas(fakeSheet([
        HEADERS,
        row('', 'A店', 'ブースX'),
        row('キャンセル', 'B店', 'ブースX'),
        row('キャンセル（11/20）', 'C店', 'ブースY'),
        row('', 'D店', 'ブースY'),
    ]));

    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), { ブースX: 1, ブースY: 1 });
});

test('getExhibitorList: キャンセル行は一覧に出さず、id は行インデックスのまま', () => {
    const gas = loadGas(fakeSheet([
        HEADERS,
        row('', 'A店', 'ブースX'),          // id 1
        row('キャンセル', 'B店', 'ブースX'), // 除く（id 2）
        row('B-3', 'C店', 'ブースY'),        // id 3
        row('キャンセル', 'D店', 'ブースY'), // 除く（id 4）
        row('', 'E店', 'ブースY'),           // id 5
    ]));

    const result = gas.getExhibitorList('sid');
    assert.equal(result.success, true);
    assert.deepEqual(plain(result.exhibitors.map(e => [e.id, e.exhibitorName])), [[1, 'A店'], [3, 'C店'], [5, 'E店']]);
});

test('申込が1件もないシートでも落ちない', () => {
    const gas = loadGas(fakeSheet([HEADERS]));

    assert.deepEqual(plain(gas.listWorkshopReservations('sid')), {});
    assert.deepEqual(plain(gas.countApplicationsByBooth('sid')), {});
    assert.deepEqual(plain(gas.getExhibitorList('sid').exhibitors), []);
});
