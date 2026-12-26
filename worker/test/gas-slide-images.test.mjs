/**
 * スライドの原本テンプレートからの画像生成（GAS: gas/code.gs、中継: worker/src/index.js）。
 *
 * 実行: node --test worker/test/gas-slide-images.test.mjs
 *
 * 速さのための作り（コピーは1回・書き出しは同時・申込のロックを握らない）が崩れないことと、
 * まとめて作っても、ほかの出展者の画像と取り違えないことを確かめる。
 *
 * GAS は Worker のテスト基盤の対象外なので、code.gs を vm で読み込み、Googleのサービスを最小のスタブに差し替える。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../src/index.js';

const SOURCE = fs.readFileSync(new URL('../../gas/code.gs', import.meta.url), 'utf8');

const HEADERS = ['座席番号', '出展名', '出展メニュー', 'プロフィール写真', 'スライド用出展名'];
const PHOTO_TAG = '{{プロフィール画像}}';
const LINK = 'ANYONE_WITH_LINK';

// vm の中で作られた配列・オブジェクトはプロトタイプが違い deepStrictEqual が通らないので、値だけの形にして比べる
const plain = (value) => JSON.parse(JSON.stringify(value));

// GASのgetBytes()と同じく -128〜127 の配列にする
const signed = (bytes) => Array.from(Int8Array.from(bytes));
const be16 = (n) => [n >> 8, n & 0xff];

function png(width, height) {
    return signed([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
        0, 0, ...be16(width), 0, 0, ...be16(height), 8, 2]);
}

// orientation を渡すと、Exifの向き（6 なら「90度回して表示」）を付ける
function jpeg(width, height, { orientation, little = false } = {}) {
    const order = (bytes) => (little ? [...bytes].reverse() : bytes);
    const exif = orientation
        ? [0x45, 0x78, 0x69, 0x66, 0, 0,
            ...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...order([0, 42]), ...order([0, 0, 0, 8]),
            ...order([0, 1]), ...order([0x01, 0x12]), ...order([0, 3]), ...order([0, 0, 0, 1]),
            ...order([0, orientation]), 0, 0]
        : null;
    return signed([0xff, 0xd8,
        0xff, 0xe0, 0, 4, 1, 1,
        ...(exif ? [0xff, 0xe1, ...be16(exif.length + 2), ...exif] : []),
        0xff, 0xc4, 0, 5, 1, 2, 3, // 大きさの区画と番号が近いが、別物
        0xff, 0xc2, 0, 11, 8, ...be16(height), ...be16(width), 1, 1, 0x11, 0,
        0xff, 0xda, 0, 2]);
}

/**
 * Googleのサービス一式のスタブ。
 * photos: { ファイルID: 画像データ }。exportImage(slide, 何回目か) で書き出しの応答を差し替えられる。
 */
function makeGoogle({ people = [], photos = {}, exportImage, folderSharing = LINK, folderLocked = false, templateSlides = 1 } = {}) {
    const calls = { copies: [], trashed: [], opened: [], exports: [], saved: [], fileSharing: [], probes: 0, sleeps: [], locks: 0 };
    const presentations = {};
    let nextId = 1;

    const blobOf = (bytes, type) => {
        const blob = { getBytes: () => bytes, getContentType: () => type, setName: (name) => { blob.name = name; return blob; } };
        return blob;
    };

    // 本番のテンプレートと同じ形: 文字の枠2つと、代替テキストで印を付けた写真の枠1つ
    function makeSlide(pres, texts, photo) {
        const slide = { id: `s${nextId++}`, texts: [...texts], photo: { ...photo } };
        const image = {
            getTitle: () => '',
            getDescription: () => PHOTO_TAG,
            getPageElementType: () => 'IMAGE',
            getLeft: () => slide.photo.left,
            getTop: () => slide.photo.top,
            getWidth: () => slide.photo.width,
            getHeight: () => slide.photo.height,
            replace: (blob) => {
                if (blob.getBytes() === UNSUPPORTED) throw new Error('この画像は使えません');
                slide.photo.bytes = blob.getBytes();
            }
        };
        for (const key of ['Left', 'Top', 'Width', 'Height']) {
            image[`set${key}`] = (value) => { slide.photo[key.toLowerCase()] = value; return image; };
        }
        Object.assign(slide, {
            getObjectId: () => slide.id,
            getImages: () => [image],
            getShapes: () => slide.texts.map((_, i) => ({
                getText: () => ({
                    asString: () => slide.texts[i],
                    replaceAllText: (from, to) => { slide.texts[i] = slide.texts[i].split(from).join(to); }
                })
            })),
            insertImage: () => {
                calls.probes++;
                return { getWidth: () => 300, getHeight: () => 400, remove() {} };
            },
            duplicate: () => {
                const copy = makeSlide(pres, slide.texts, slide.photo);
                pres.slides.splice(pres.slides.indexOf(slide) + 1, 0, copy);
                return copy;
            }
        });
        return slide;
    }

    function makePresentation(id) {
        const pres = { id, slides: [], closed: false, appended: [] };
        for (let i = 0; i < templateSlides; i++) {
            pres.slides.push(makeSlide(pres, ['{{出展名}}', '{{メニュー}}'], { left: 100, top: 50, width: 400, height: 400 }));
        }
        Object.assign(pres, {
            getSlides: () => [...pres.slides],
            appendSlide: (slide) => pres.appended.push(slide.id),
            saveAndClose: () => { pres.closed = true; }
        });
        presentations[id] = pres;
        return pres;
    }

    const folder = {
        sharing: folderSharing,
        getSharingAccess: () => folder.sharing,
        setSharing: (access) => {
            if (folderLocked) throw new Error('フォルダの持ち主ではありません');
            folder.sharing = access;
        },
        createFile: (blob) => {
            const id = `img${calls.saved.length + 1}`;
            calls.saved.push({ name: blob.name, content: Buffer.from(blob.getBytes()).toString() });
            return { getId: () => id, getUrl: () => `https://drive.example/${id}`, setSharing: () => calls.fileSharing.push(id) };
        }
    };

    const exportCounts = {};
    const respond = (request) => {
        const url = new URL(request.url);
        const pres = presentations[url.pathname.split('/')[3]];
        assert.equal(pres.closed, true, '保存してから書き出す');
        const slide = pres.slides.find(s => s.id === url.searchParams.get('pageid'));
        exportCounts[slide.id] = (exportCounts[slide.id] || 0) + 1;
        calls.exports.push(slide.id);
        const custom = exportImage && exportImage(slide, exportCounts[slide.id]);
        const { status = 200, content = slide.texts.join('|'), type = 'image/png' } = custom || {};
        return { getResponseCode: () => status, getBlob: () => blobOf([...Buffer.from(content)], type) };
    };

    const rows = [HEADERS, ...people.map(p => [p.seat || '', p.name, p.menu || '', p.photo || '', p.slideName || ''])];
    const context = vm.createContext({
        console: { log() {}, error() {}, warn() {} },
        SpreadsheetApp: {
            openById: () => ({
                getSheetByName: () => ({
                    getDataRange: () => ({ getValues: () => rows }),
                    getRange: (row, col, numRows) => ({ getValues: () => rows.slice(row - 1, row - 1 + numRows).map(r => [r[col - 1]]) })
                })
            })
        },
        DriveApp: {
            Access: { ANYONE_WITH_LINK: LINK },
            Permission: { VIEW: 'VIEW' },
            getRootFolder: () => 'マイドライブ',
            getFolderById: () => ({
                getFoldersByName: () => ({ hasNext: () => true, next: () => folder })
            }),
            getFileById: (id) => {
                // 削除された・共有が制限されたファイルは、開くところで例外になる
                if (id !== 'TEMPLATE' && !photos[id]) throw new Error('No item with the given ID could be found');
                return {
                    getBlob: () => blobOf(photos[id], 'image/jpeg'),
                    makeCopy: (name, dest) => {
                        const copyId = `copy${calls.copies.length + 1}`;
                        calls.copies.push({ from: id, name, dest });
                        makePresentation(copyId);
                        return { getId: () => copyId, setTrashed: () => calls.trashed.push(copyId) };
                    }
                };
            }
        },
        SlidesApp: {
            PageElementType: { IMAGE: 'IMAGE' },
            openById: (id) => { calls.opened.push(id); return presentations[id] || makePresentation(id); }
        },
        UrlFetchApp: { fetchAll: (requests) => requests.map(respond) },
        ScriptApp: { getOAuthToken: () => 'token' },
        Utilities: {
            DigestAlgorithm: { MD5: 'md5' },
            sleep: (ms) => calls.sleeps.push(ms),
            computeDigest: (algorithm, bytes) => [...crypto.createHash(algorithm).update(Buffer.from(bytes)).digest()],
            base64Encode: (bytes) => Buffer.from(bytes).toString('base64')
        },
        LockService: { getScriptLock: () => ({ waitLock: () => { calls.locks++; }, releaseLock() {} }) },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: (text) => ({ setMimeType: () => ({ getContent: () => text }) })
        }
    });
    vm.runInContext(SOURCE, context, { filename: 'code.gs' });

    return { gas: context, calls, presentations };
}

const post = (gas, body) => JSON.parse(gas.doPost({ parameter: {}, postData: { contents: JSON.stringify(body) } }).getContent());
const batch = (ids, extra = {}) => ({
    action: 'generate_batch_images', templateId: 'TEMPLATE', imageType: 'earlySns', spreadsheetId: 'EVENT', exhibitorIds: ids, ...extra
});

const PEOPLE = [
    { name: 'さくら', menu: 'タロット', photo: 'https://lh3.googleusercontent.com/d/photoA' },
    { name: 'もみじ', menu: '整体', photo: 'https://lh3.googleusercontent.com/d/photoB' },
    { name: 'つばき', menu: '手相', slideName: 'つば\nき', photo: 'https://drive.google.com/file/d/photoC/view?usp=drivesdk' }
];
// Driveからは読めるが、スライドには貼れない写真
const UNSUPPORTED = png(9999, 9999);
const PHOTOS = { photoA: jpeg(800, 400), photoB: png(300, 600), photoC: png(500, 500) };

test('まとめて生成: テンプレートのコピーは1回だけで、1人1枚のスライドに書き込む', () => {
    const { gas, calls, presentations } = makeGoogle({ people: PEOPLE, photos: PHOTOS });

    const result = post(gas, batch([1, 2, 3]));

    assert.equal(result.success, true);
    assert.deepEqual([result.total, result.succeeded, result.failed], [3, 3, 0]);
    assert.equal(calls.copies.length, 1);
    assert.equal(calls.copies[0].dest, 'マイドライブ', 'コピー先は実行アカウント自身のマイドライブ');
    assert.deepEqual(calls.sleeps, [], '順調なら待ち時間を入れない');

    // 自分の名前のファイルに、自分のスライドの中身が入っている
    assert.deepEqual(calls.saved, [
        { name: 'さくら_earlySns.png', content: 'さくら|タロット' },
        { name: 'もみじ_earlySns.png', content: 'もみじ|整体' },
        { name: 'つばき_earlySns.png', content: 'つば\nき|手相' }
    ]);

    // 結果は出展者の順で、編集用のURLはその人のスライドを指す
    const slides = presentations.copy1.slides;
    assert.deepEqual(slides.map(s => s.texts[0]), ['さくら', 'もみじ', 'つば\nき']);
    result.results.forEach((r, i) => {
        assert.equal(r.exhibitorId, i + 1);
        assert.equal(r.slideId, slides[i].id);
        assert.equal(r.presentationUrl, `https://docs.google.com/presentation/d/copy1/edit#slide=id.${slides[i].id}`);
        assert.equal(r.downloadUrl, `https://lh3.googleusercontent.com/d/img${i + 1}`);
    });

    // 一時ファイルは片付ける
    assert.deepEqual(calls.trashed, ['copy1']);
});

test('キャンセルした方（A列に「キャンセル」）の画像は、指定されても作らない', () => {
    const people = [PEOPLE[0], { ...PEOPLE[1], seat: 'キャンセル（12/20）' }, PEOPLE[2]];

    // 一覧を読み込んだあとにキャンセルになった場合（番号で指定される）と、全員を頼む場合（空の配列）
    for (const ids of [[1, 2, 3], []]) {
        const { gas, calls, presentations } = makeGoogle({ people, photos: PHOTOS });
        const result = post(gas, batch(ids));

        assert.deepEqual(result.results.map(r => [r.exhibitorId, r.exhibitorName]), [[1, 'さくら'], [3, 'つばき']]);
        assert.deepEqual(calls.saved.map(s => s.name), ['さくら_earlySns.png', 'つばき_earlySns.png']);
        assert.equal(presentations.copy1.slides.length, 2, 'スライドにも入れない');
    }

    // キャンセルした方だけを指定されたら、テンプレートのコピーも作らない
    const { gas, calls } = makeGoogle({ people, photos: PHOTOS });
    const result = post(gas, batch([2]));
    assert.deepEqual([result.success, result.total], [true, 0]);
    assert.deepEqual(calls.copies, []);
});

test('テンプレートに2枚目以降があっても、使うのは1枚目だけ', () => {
    const { gas, calls } = makeGoogle({ people: PEOPLE, photos: PHOTOS, templateSlides: 2 });

    post(gas, batch([1, 2]));

    assert.deepEqual(calls.saved.map(s => s.content), ['さくら|タロット', 'もみじ|整体']);
});

test('「作成用スライドを残す」を選ぶと、一時ファイルを消さない', () => {
    const { gas, calls } = makeGoogle({ people: PEOPLE, photos: PHOTOS });

    post(gas, batch([1, 2], { options: { keepSlide: true } }));

    assert.deepEqual(calls.trashed, []);
});

test('画像生成は申込のロックを握らない（生成中も申込を受け付けられる）', () => {
    const { gas, calls } = makeGoogle({ people: PEOPLE, photos: PHOTOS });

    post(gas, batch([1]));
    assert.equal(calls.locks, 0);

    // それ以外は、これまでどおりロックの中で処理する
    const unknown = post(gas, { action: 'nazo' });
    assert.equal(calls.locks, 1);
    assert.match(unknown.error, /未対応のアクション/);
});

test('必要な項目が足りないときは、理由をJSONで返す', () => {
    const { gas } = makeGoogle({ people: PEOPLE });

    const result = post(gas, { action: 'generate_batch_images', imageType: 'earlySns' });

    assert.equal(result.success, false);
    assert.match(result.error, /templateId/);
});

test('写真: 縦横比を保って枠の中央に収め、大きさを測るためだけの貼り付けはしない', () => {
    const { gas, calls, presentations } = makeGoogle({ people: PEOPLE, photos: PHOTOS });

    post(gas, batch([1, 2]));

    const [wide, tall] = presentations.copy1.slides.map(s => s.photo);
    assert.deepEqual([wide.left, wide.top, wide.width, wide.height], [100, 150, 400, 200]);
    assert.deepEqual([tall.left, tall.top, tall.width, tall.height], [200, 50, 200, 400]);
    assert.deepEqual(wide.bytes, PHOTOS.photoA);
    assert.deepEqual(tall.bytes, PHOTOS.photoB);
    assert.equal(calls.probes, 0);
});

test('写真: 大きさを読めないもの・90度回して表示するものは、スライドに置いて測る', () => {
    const { gas } = makeGoogle();
    const size = (bytes) => { const s = gas.readImageSize(bytes); return s && plain(s); };

    assert.deepEqual(size(png(1080, 1350)), { width: 1080, height: 1350 });
    assert.deepEqual(size(jpeg(800, 600)), { width: 800, height: 600 });
    assert.deepEqual(size(jpeg(800, 600, { orientation: 1 })), { width: 800, height: 600 });
    assert.deepEqual(size(jpeg(800, 600, { orientation: 3, little: true })), { width: 800, height: 600 }, '上下逆は縦横が変わらない');
    assert.equal(size(jpeg(800, 600, { orientation: 6 })), null);
    assert.equal(size(jpeg(800, 600, { orientation: 8, little: true })), null);
    assert.equal(size(signed(Buffer.from('GIF89a........................'))), null);
    assert.equal(size([]), null);
    assert.equal(size(jpeg(800, 600).slice(0, 10)), null, '途中で切れている');

    const { gas: gas2, calls, presentations } = makeGoogle({ people: PEOPLE, photos: { photoA: jpeg(800, 600, { orientation: 6 }) } });
    post(gas2, batch([1]));
    assert.equal(calls.probes, 1);
    const photo = presentations.copy1.slides[0].photo;
    assert.deepEqual([photo.width, photo.height], [300, 400], '測った縦横比（3:4）で収まる');
});

test('写真を入れられない人は、仮の画像のまま成功にせず、理由を返す（ほかの人の分は作る）', () => {
    const people = [
        PEOPLE[0],
        { name: '消えた写真', photo: 'https://lh3.googleusercontent.com/d/deleted' },
        { name: '写真なし' },
        { name: '貼れない写真', photo: 'https://lh3.googleusercontent.com/d/unsupported' },
        { name: 'IDの無いURL', photo: 'https://drive.google.com/drive/my-drive' },
        PEOPLE[1]
    ];
    const { gas, calls } = makeGoogle({ people, photos: { ...PHOTOS, unsupported: UNSUPPORTED } });

    const result = post(gas, batch([1, 2, 3, 4, 5, 6]));

    assert.deepEqual(result.results.map(r => r.success), [true, false, false, false, false, true]);
    assert.match(result.results[1].error, /写真を開けません.*「プロフィール写真」列/);
    assert.match(result.results[2].error, /写真が登録されていません/);
    assert.match(result.results[3].error, /貼れません（この画像は使えません）/);
    assert.match(result.results[4].error, /写真を開けません/);
    assert.deepEqual(calls.saved.map(s => s.name), ['さくら_earlySns.png', 'もみじ_earlySns.png']);
});

test('写真の枠が無いテンプレートなら、写真が無くても画像を作る', () => {
    const { gas } = makeGoogle();
    const slide = { getImages: () => [], getShapes: () => [] };

    assert.doesNotThrow(() => gas.insertProfileImageInSlide(slide, ''));
});

test('前回の写真が開けるか: 1度の失敗では決めつけず、2度続けて開けなければ「開けない」とする', () => {
    const { gas, calls } = makeGoogle({ photos: PHOTOS });

    assert.equal(gas.canOpenProfilePhoto('https://lh3.googleusercontent.com/d/photoA'), true);
    assert.equal(calls.sleeps.length, 0);
    assert.equal(gas.canOpenProfilePhoto('https://lh3.googleusercontent.com/d/deleted'), false);
    assert.equal(calls.sleeps.length, 1);
    // Drive以外のURLには、受付の中から取りにいかない（スタブに fetch は無いので、呼べば失敗する）
    assert.equal(gas.canOpenProfilePhoto('https://example.com/photo.jpg'), true);
    assert.equal(calls.sleeps.length, 1);
});

test('書き出しを一時的に断られたら、断られた分だけ間を空けてやり直す', () => {
    const { gas, calls, presentations } = makeGoogle({
        people: PEOPLE,
        photos: PHOTOS,
        exportImage: (slide, count) => (slide.texts[0] === 'もみじ' && count === 1 ? { status: 429 } : null)
    });

    const result = post(gas, batch([1, 2, 3]));

    assert.equal(result.succeeded, 3);
    const [a, b, c] = presentations.copy1.slides.map(s => s.id);
    assert.deepEqual(calls.exports, [a, b, c, b]);
    assert.equal(calls.sleeps.length, 1);
});

test('1人だけ書き出せなくても、ほかの人の画像は作る', () => {
    const { gas, calls } = makeGoogle({
        people: PEOPLE,
        photos: PHOTOS,
        // ログイン画面などのHTMLが200で返ってきても、画像として保存しない
        exportImage: (slide) => (slide.texts[0] === 'もみじ' ? { type: 'text/html' } : null)
    });

    const result = post(gas, batch([1, 2, 3]));

    assert.deepEqual(result.results.map(r => r.success), [true, false, true]);
    assert.match(result.results[1].error, /書き出せませんでした/);
    assert.equal(result.results[1].exhibitorName, 'もみじ');
    assert.deepEqual(calls.saved.map(s => s.name), ['さくら_earlySns.png', 'つばき_earlySns.png']);
});

test('全員分に同じ画像が返ってきたら、ほかの人の名前では保存しない', () => {
    const { gas, calls } = makeGoogle({
        people: PEOPLE,
        photos: PHOTOS,
        exportImage: () => ({ content: '1枚目の画像' })
    });

    const result = post(gas, batch([1, 2, 3]));

    assert.deepEqual(result.results.map(r => r.success), [true, false, false]);
    assert.deepEqual(calls.saved.map(s => s.name), ['さくら_earlySns.png']);
});

test('公開設定: フォルダが公開なら画像ごとの設定は省き、公開にできないときだけ1枚ずつ設定する', () => {
    const open = makeGoogle({ people: PEOPLE, photos: PHOTOS, folderSharing: 'PRIVATE' });
    post(open.gas, batch([1, 2]));
    assert.deepEqual(open.calls.fileSharing, [], '非公開だったフォルダは公開にしてから入れる');

    const locked = makeGoogle({ people: PEOPLE, photos: PHOTOS, folderSharing: 'PRIVATE', folderLocked: true });
    post(locked.gas, batch([1, 2]));
    assert.deepEqual(locked.calls.fileSharing, ['img1', 'img2']);
});

test('スライドの結合: 1つのファイルに複数人いても、指定したスライドを使う', () => {
    const { gas, calls, presentations } = makeGoogle({ people: PEOPLE, photos: PHOTOS });
    const made = post(gas, batch([1, 2, 3])).results;
    calls.opened.length = 0;

    const result = post(gas, {
        action: 'combine_presentations_append',
        targetId: 'COMBINED',
        presentationIds: ['copy1', 'copy1', 'OLD'],
        slideIds: [made[2].slideId, made[0].slideId, '']
    });

    assert.deepEqual(result, { success: true, count: 3 });
    assert.deepEqual(presentations.COMBINED.appended, [made[2].slideId, made[0].slideId, presentations.OLD.slides[0].id],
        'スライドの指定が無い以前の生成結果は1枚目を使う');
    assert.deepEqual(calls.opened, ['COMBINED', 'copy1', 'OLD'], '同じファイルは1度しか開かない');
});

test('出展者一覧: 画像生成を同時に投げてよいことを管理画面へ知らせる', () => {
    const { gas } = makeGoogle({ people: PEOPLE });

    // 管理画面の一覧は本人確認のあるPOSTで読む（確認そのものは personal-data.test.mjs で確かめる）
    gas.verifyAdminAccessToken = () => {};
    const list = post(gas, { action: 'get_exhibitors', spreadsheetId: 'EVENT', accessToken: 'owner' });

    assert.equal(list.parallelImages, true);
    assert.equal(list.exhibitors.length, 3);
});

test('Worker: 「スライドを残す」と、結合するスライドの指定をGASへ渡す', async (t) => {
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ success: true, results: [] }));
    });
    const env = { GAS_URL: 'https://gas.example/exec', ADMIN_PASSWORD: 'pw' };
    const send = (path, body) => worker.fetch(new Request(`https://worker.example${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${btoa('pw')}` },
        body: JSON.stringify(body)
    }), env, {});

    await send('/api/admin/generate-batch-images', { templateId: 'T', imageType: 'venue', exhibitorIds: [1], options: { keepSlide: true } });
    await send('/api/admin/combine-presentations', { action: 'combine_presentations_append', targetId: 'C', presentationIds: ['p'], slideIds: ['s1'] });

    assert.deepEqual(sent[0].options, { keepSlide: true });
    assert.deepEqual(sent[1].slideIds, ['s1']);
});

test('申込: 引き継いだ前回の写真がもう開けなければ、「登録済み」にせず公式LINEでの回収に回す', () => {
    const apply = (body) => {
        const { gas } = makeGoogle({ photos: PHOTOS });
        const saved = [];
        // 受付の本筋（写真の扱い）だけを見るため、保存・メール・料金計算は差し替える
        Object.assign(gas, {
            calculatePrice: () => ({ totalFee: 0 }),
            saveToSpreadsheet: (data) => saved.push(data),
            sendConfirmationEmail() {},
            sendAdminEmail() {},
            buildLineConfirmationText: () => '',
            saveImageToDrive: () => 'https://lh3.googleusercontent.com/d/new'
        });
        gas.SpreadsheetApp.flush = () => {};
        const result = post(gas, { name: '申込者', ...body });
        assert.equal(result.success, true, '写真が開けなくても、申込は受け付ける');
        return { result, url: saved[0].profileImageUrl };
    };
    const deleted = 'https://lh3.googleusercontent.com/d/deleted';

    const lost = apply({ profileImageUrl: deleted });
    assert.equal(lost.url, '');
    assert.equal(lost.result.imageStatus, 'missing');
    assert.ok(lost.result.imageStatusText.includes(deleted), 'どの写真が開けなかったかをシートとメールに残す');

    const kept = apply({ profileImageUrl: PEOPLE[0].photo });
    assert.deepEqual([kept.url, kept.result.imageStatus], [PEOPLE[0].photo, 'ok']);

    // 新しい写真を送ってきたときは、前回の写真が開けなくても関係ない
    const replaced = apply({ profileImageUrl: deleted, profileImageBase64: 'AAAA' });
    assert.deepEqual([replaced.url, replaced.result.imageStatus], ['https://lh3.googleusercontent.com/d/new', 'ok']);
});
