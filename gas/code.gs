/**
 * ぶち癒しフェスタ東京 Google Apps Script
 * データ受信・金額計算・スプレッドシート保存・メール送信
 * (Based on initial implementation by Claude, with image upload features)
 */

// ========================================
// 設定
// ========================================
const CONFIG = {
  // スプレッドシートID
  SPREADSHEET_ID: '1lJy6rcEiHawekobSmEe3evtbFwcNh7WDnQ_GZ_WcHnY',
  SHEET_NAME: '申込データ',
  // 満枠のブースへの申込（キャンセル待ち）を保存するシート。列は「申込データ」と同じ。
  // 出展者一覧・SNS画像・確認メール再送は「申込データ」だけを見るので、ここの行は対象外になる。
  // 繰り上げは管理画面の「キャンセル待ち」タブから行う（行を「申込データ」へ移し、振込先入りの案内を送る）。
  WAITLIST_SHEET_NAME: 'キャンセル待ち',
  
  // Google Drive 画像保存フォルダID
  DRIVE_FOLDER_ID: '12WmOIcUQPGxZEwl5jCoabLfeqmAdjQ4F',
  
  // メール設定
  ADMIN_EMAIL: 'buchi.iyashi.tokyo.info@gmail.com',
  REPLY_TO_EMAIL: 'buchi.iyashi.tokyo.info@gmail.com',

  // 公式LINE（画像が登録できなかった場合の受け取り窓口）
  OFFICIAL_LINE_URL: 'https://lin.ee/uqhsDx3',

  // 申込フォームのLIFFが属するLINEログインチャネルのID（LIFF IDの「-」より前の部分）。
  // LINE連携での前回内容呼び出しで、届いたアクセストークンが自分たちのチャネルで
  // 発行されたものかを確かめるのに使う。
  LINE_LOGIN_CHANNEL_ID: '2008192225',
  
  // お振込先（申込完了のLINEメッセージで使う）。
  // 確認メールの振込先は mail_template.html に直接書いてあるため、変更するときは両方を直すこと。
  BANK_ACCOUNT: [
    ['銀行名', 'GMOあおぞらネット銀行'],
    // 銀行アプリやATMでアルファベットの「GMO」では探せない方がいるため、カナとコードも載せる
    ['銀行名（カナ）', 'ジーエムオーアオゾラネット銀行'],
    ['金融機関コード', '0310'],
    ['支店名', 'にじ支店（３０２）'],
    ['口座種別', '普通'],
    ['口座番号', '3249690'],
    ['口座名義', 'スズキ　カズコ']
  ],
  // お振込先のすぐ下に出す注意書き（確認メールにも同じ文を載せている）
  BANK_ACCOUNT_NOTES: [
    '※銀行名の検索では「ジーエムオー」と入力するか、金融機関コード「0310」で探してください。',
    '※「あおぞら銀行」とは別の銀行です。お間違えのないようご注意ください。'
  ],

  // 会員割引
  MEMBER_DISCOUNT: 2000,
  
  // 単価（二次会は現場徴収のため除外）
  UNIT_PRICES: {
    chair: 100,
    power: 500,
    staff: 1000,
    party: 5000
  },
  
  // ブース定義（バリデーション・再計算用）
  BOOTHS: {
    "inner_half": { name: "内側半テーブル（標準1名）", regular: 8000, earlyBird: 7500, maxStaff: 0, maxChairs: 0 },
    "inner_1": { name: "内側1テーブル（標準2名）", regular: 15000, earlyBird: 14000, maxStaff: 0, maxChairs: 0 },
    "inner_2": { name: "内側2テーブル（標準4名）", regular: 26000, earlyBird: 26000, maxStaff: 0, maxChairs: 0 },
    "inner_prod_half": { name: "内側物販半テーブル（標準1名）", regular: 7000, earlyBird: 6500, maxStaff: 0, maxChairs: 0 },
    "inner_prod_1": { name: "内側物販1テーブル（標準2名）", regular: 13000, earlyBird: 12000, maxStaff: 0, maxChairs: 0 },
    "inner_prod_2": { name: "内側物販2テーブル（標準4名）", regular: 23000, earlyBird: 23000, maxStaff: 0, maxChairs: 0 },
    "wall_half": { name: "壁側半テーブル（標準1名）", regular: 9000, earlyBird: 8500, maxStaff: 0, maxChairs: 0 },
    "wall_1": { name: "壁側1テーブル（標準2名）", regular: 17000, earlyBird: 16000, maxStaff: 1, maxChairs: 1 },
    "wall_2": { name: "壁側2テーブル（標準4名）", regular: 30000, earlyBird: 30000, maxStaff: 2, maxChairs: 2 },
    "wall_prod_half": { name: "壁側物販半テーブル（標準1名）", regular: 9000, earlyBird: 8500, maxStaff: 0, maxChairs: 0 },
    "wall_prod_1": { name: "壁側物販1テーブル（標準2名）", regular: 17000, earlyBird: 16000, maxStaff: 1, maxChairs: 1 },
    "wall_prod_2": { name: "壁側物販2テーブル（標準4名）", regular: 30000, earlyBird: 30000, maxStaff: 2, maxChairs: 2 },
    "body_small": { name: "ボディケアブース小（標準1名）", regular: 15000, earlyBird: 14500, maxStaff: 0, maxChairs: 0 },
    "body_large": { name: "ボディケアブース大（標準2名）", regular: 20000, earlyBird: 19000, maxStaff: 1, maxChairs: 1 }
  }
};

// キャンセル待ちの申込としてWorkerが送ってくる action（worker/src/index.js の GAS_ACTION_APPLY_WAITLIST と揃える）
const ACTION_APPLY_WAITLIST = 'apply_waitlist';
// 定員（残枠）を設定したブースへの申込としてWorkerが送ってくる action（worker/src/index.js の GAS_ACTION_APPLY_LIMITED と揃える）。
// 保存の直前に「申込データ」の件数を数え、定員に達していればキャンセル待ち（または受付終了）にする。
// action にしてあるのは、定員を知らない古いデプロイが定員を超えて通常の申込（振込先入りの案内）を受けないようにするため。
const ACTION_APPLY_LIMITED = 'apply_limited';
// ワークショップの時間帯を押さえる申込（worker/src/index.js の GAS_ACTION_APPLY_WORKSHOP と揃える）。
// 定員の判定は apply_limited と同じ。別の action にしてあるのは、ワークショップを知らない古いデプロイが
// 時間帯も料金も記録しないまま受け付けてしまわないよう、「未対応のアクション」で止めるため。
const ACTION_APPLY_WORKSHOP = 'apply_workshop';
// 定員に達していて、キャンセル待ちも受け付けないときのエラーコード（Workerが申込者向けの文言に置き換える）
const ERROR_CODE_BOOTH_FULL = 'booth_full';

// ワークショップブース（オプション）。時間帯ごとに1名だけ、申込者が選んだ時間帯を先着順で押さえる。
// 時間帯・料金はWorkerが最新の設定（config.json の workshop）から付けてくる（workshopSlot / workshopLabel / workshopFee）。
const WORKSHOP_SLOT_HEADER = 'ワークショップ時間帯';
const WORKSHOP_FEE_HEADER = 'ワークショップ料金';
// 1つの時間帯に入れる人数（worker/src/index.js の WORKSHOP_SLOT_CAPACITY と揃える）
const WORKSHOP_SLOT_CAPACITY = 1;
// キャンセル待ちの申込は時間帯を押さえず、この接頭辞を付けて希望として残す（空きの数には入れない）。
// 繰り上げで割り当てるときは、事務局がこの接頭辞を消して「11:00〜12:30」の形にする。
const WORKSHOP_WISH_PREFIX = '希望：';
// 選んだ時間帯が先に埋まっていたときのエラーコード（Workerが申込者向けの文言に置き換える）
const ERROR_CODE_WORKSHOP_SLOT_TAKEN = 'workshop_slot_taken';
// マスターDBの「申込区分」列に入れる値（通常の申込は空欄）
const WAITLIST_LABEL = 'キャンセル待ち';

// ========================================
// メインエントリポイント
// ========================================

// 認証コードは4桁なので、回数を限らないと総当たりで他人の申込内容（電話番号・住所）まで届いてしまう。
// 続けて間違えたメールアドレスは、しばらく受け付けない
const AUTH_MAX_FAILURES = 10;
const AUTH_LOCK_SEC = 3600;

// 申込者の検索は大文字小文字と空白を区別しないので、数えるときも同じ扱いにそろえる
function authFailureKey(email) {
  return 'auth_fail_' + String(email).replace(/[\s\u3000]/g, '').toLowerCase();
}

function assertAuthNotLocked(email) {
  const failures = Number(CacheService.getScriptCache().get(authFailureKey(email))) || 0;
  if (failures >= AUTH_MAX_FAILURES) {
    throw new Error('認証コードの間違いが続いたため、受付を一時止めています。1時間ほどおいてからお試しください');
  }
}

function recordAuthFailure(email) {
  const cache = CacheService.getScriptCache();
  const key = authFailureKey(email);
  cache.put(key, String((Number(cache.get(key)) || 0) + 1), AUTH_LOCK_SEC);
}

// リピーター検索 (doGet)
function doGet(e) {
  try {
    const action = e.parameter.action;
    
    // リピーターチェック（認証コード送信）
    if (action === 'send_auth_code') {
      const email = e.parameter.email;
      const name = e.parameter.name;
      
      if (!email || !name) {
        throw new Error('Name and Email are required');
      }
      assertAuthNotLocked(email);
      
      // まず該当者がいるかチェック
      const checkResult = searchRepeater(name, email);
      if (!checkResult.found) {
        return ContentService
          .createTextOutput(JSON.stringify({ success: false, error: '該当するデータが見つかりませんでした' }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      
      // 認証コード生成 (4桁数字)
      const code = Math.floor(1000 + Math.random() * 9000).toString();
      
      // キャッシュに保存 (有効期限10分)
      const cache = CacheService.getScriptCache();
      const cacheKey = `auth_${email}`; // メールアドレスをキーにする
      cache.put(cacheKey, code, 600);
      
      // メール送信
      sendAuthEmail(email, code);
      
      return ContentService
        .createTextOutput(JSON.stringify({ success: true }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    
    // リピーターチェック（認証コード検証）
    if (action === 'verify_auth_code') {
      const email = e.parameter.email;
      const name = e.parameter.name;
      const code = e.parameter.code;
      
      if (!email || !name || !code) {
        throw new Error('Missing required parameters');
      }
      assertAuthNotLocked(email);
      
      // キャッシュからコード取得
      const cache = CacheService.getScriptCache();
      const cacheKey = `auth_${email}`;
      const savedCode = cache.get(cacheKey);
      
      if (savedCode && savedCode === code) {
        // 認証成功 -> データを返す
        const result = searchRepeater(name, email);
        cache.remove(cacheKey); // 使い終わったコードは削除
        cache.remove(authFailureKey(email));
        
        return ContentService
          .createTextOutput(JSON.stringify({ success: true, ...result }))
          .setMimeType(ContentService.MimeType.JSON);
      } else {
        // 認証失敗
        // コードを送っていない・期限切れのときは当てようがないので数えない
        if (savedCode) recordAuthFailure(email);
        return ContentService
          .createTextOutput(JSON.stringify({ success: false, error: '認証コードが正しくないか、有効期限切れです' }))
          .setMimeType(ContentService.MimeType.JSON);
      }
    }
    
    // LINE連携による前回内容の呼び出し。
    // userIdをそのまま受け取ると、他人のuserIdを知っているだけで個人情報を引けてしまう。
    // LIFFのアクセストークンを受け取り、LINE側で本人確認できたuserIdだけで検索する。
    if (action === 'search_by_line') {
      const result = searchRepeaterByLineToken(e.parameter.accessToken);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 申込フォームのスライドプレビュー用に、テンプレートの背景画像を返す。
    // 背景は開催ごとに差し替えるため、プレビューはテンプレートから都度取り出す。
    if (action === 'get_slide_background') {
      const presentationId = e.parameter.presentationId;
      if (!presentationId) throw new Error('presentationId is required');
      const result = getSlideBackgroundImage(presentationId);

      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 出展者一覧取得（内容確認ページ用）。
    // このURLは誰でも開けるので、公開してよい項目だけを返す。
    // 氏名・メールアドレスの入った一覧は、本人確認のあるPOSTの get_exhibitors で返す
    if (action === 'get_exhibitors') {
      const result = getPublicExhibitorList(e.parameter.spreadsheetId);

      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // ブースごとの申込数と、ワークショップの時間帯ごとの予約（申込フォームの空き状況・管理画面用）
    if (action === 'get_booth_counts') {
      const spreadsheetId = e.parameter.spreadsheetId;
      const result = {
        success: true,
        counts: countApplicationsByBooth(spreadsheetId),
        workshopReservations: listWorkshopReservations(spreadsheetId)
      };

      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService
      .createTextOutput(JSON.stringify({ error: `Invalid action (GAS): ${action}` }))
      .setMimeType(ContentService.MimeType.JSON);
      
  } catch (error) {
    return ContentService
      .createTextOutput(JSON.stringify({ error: error.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// 過去データ検索（氏名＋メールアドレス。メール認証後に呼ばれる）
function searchRepeater(name, email) {
  // 照合用正規化関数
  const normalize = (str) => String(str || '').replace(/[\s\u3000]/g, '').toLowerCase();
  const targetEmail = normalize(email);
  const targetName = normalize(name);

  // 氏名とメールアドレスの両方が一致する場合のみ
  return searchRepeaterRows((row, getCell, idx) => {
    if (idx.email < 0) return false;
    return normalize(getCell(row, idx.email)) === targetEmail
      && normalize(getCell(row, idx.name)) === targetName;
  });
}

/**
 * LIFFのアクセストークンで本人確認し、そのLINEユーザーIDで過去の申込を探す。
 *
 * LINEユーザーIDがマスターDBに記録され始める前の申込は見つからないため、
 * found:false のときはフォーム側で従来のメール認証へ案内する。
 */
function searchRepeaterByLineToken(accessToken) {
  if (!accessToken) {
    return { success: false, error: 'LINEの認証情報がありません' };
  }

  const userId = verifyLineAccessToken(accessToken);
  if (!userId) {
    return { success: false, error: 'LINEの本人確認に失敗しました' };
  }

  const result = searchRepeaterRows((row, getCell, idx) => {
    if (idx.lineUserId < 0) return false;
    return String(getCell(row, idx.lineUserId)).trim() === userId;
  });
  return { success: true, ...result };
}

/**
 * LIFFのアクセストークンを検証し、本人のLINEユーザーIDを返す。検証できなければ空文字。
 * 他チャネルで発行されたトークンを受け付けないよう、発行元チャネルも照合する。
 */
function verifyLineAccessToken(accessToken) {
  try {
    const verifyRes = UrlFetchApp.fetch(
      'https://api.line.me/oauth2/v2.1/verify?access_token=' + encodeURIComponent(accessToken),
      { muteHttpExceptions: true }
    );
    if (verifyRes.getResponseCode() !== 200) return '';
    const verified = JSON.parse(verifyRes.getContentText());
    if (String(verified.client_id) !== CONFIG.LINE_LOGIN_CHANNEL_ID) return '';
    if (!(verified.expires_in > 0)) return '';

    const profileRes = UrlFetchApp.fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: 'Bearer ' + accessToken },
      muteHttpExceptions: true
    });
    if (profileRes.getResponseCode() !== 200) return '';
    const profile = JSON.parse(profileRes.getContentText());
    return profile.userId || '';
  } catch (e) {
    console.error('verifyLineAccessToken error:', e);
    return '';
  }
}

/**
 * マスターDBから条件に合う申込行を新しい順に集める。
 * @param {function(Array, function, Object): boolean} matchRow 行ごとの一致判定
 */
function searchRepeaterRows(matchRow) {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  
  if (!sheet) return { found: false }; // シートがなければデータなし
  
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return { found: false }; // ヘッダーのみならデータなし

  const headers = data[0]; // ヘッダー行
  
  // 列インデックスを特定（新旧両フォーマット対応）
  // 新形式: 開催回, 申込日時, 氏名...
  // 旧形式: 元ファイル名, 申込日時, 氏名...
  // イベント形式: 座席番号, 申込日時, 氏名...
  const getColIndex = (names) => {
    for (const name of names) {
      const idx = headers.indexOf(name);
      if (idx > -1) return idx;
    }
    return -1;
  };
  
  const idx = {
    eventName: getColIndex(['開催回', '元ファイル名']), // 新形式または旧形式
    submittedAt: getColIndex(['申込日時']),
    name: getColIndex(['氏名']),
    email: getColIndex(['メールアドレス']),
    furigana: getColIndex(['フリガナ']),
    phone: getColIndex(['電話番号']),
    zip: getColIndex(['郵便番号']),
    address: getColIndex(['住所']),
    category: getColIndex(['出展カテゴリ']),
    specialtyGenres: getColIndex(['得意ジャンル']),
    exhibitorName: getColIndex(['出展名']),
    menuName: getColIndex(['出展メニュー']),
    advanceReservation: getColIndex(['事前予約']),
    selfIntro: getColIndex(['自己紹介']),
    shortPR: getColIndex(['一言PR']),
    photoUrl: getColIndex(['プロフィール写真']),
    equipment: getColIndex(['ボディーブース持ち込み物品']),
    boothName: getColIndex(['出展ブース']),
    sns: getColIndex(['SNS']),
    lineUserId: getColIndex(['LINEユーザーID']),
    exhibitorNameSlide: getColIndex(['スライド用出展名'])
  };
  
  // 安全に日付をフォーマット
  const formatDate = (val) => {
    if (!val) return '';
    try {
      const d = new Date(val);
      if (isNaN(d.getTime())) return ''; // Invalid Date
      return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');
    } catch (e) {
      return '';
    }
  };
  
  // 安全にセル値を取得
  const getCell = (row, colIdx) => {
    if (colIdx < 0 || colIdx >= row.length) return '';
    return row[colIdx] || '';
  };
  
  const matches = [];

  // 新しい順に検索（後ろから、ヘッダー行はスキップ）
  for (let i = data.length - 1; i > 0; i--) {
    const row = data[i];
    if (matchRow(row, getCell, idx)) {
      matches.push({
        eventName: getCell(row, idx.eventName) || '',
        submittedAt: formatDate(getCell(row, idx.submittedAt)),
        name: getCell(row, idx.name),
        email: getCell(row, idx.email),
        furigana: getCell(row, idx.furigana),
        phone: normalizePhoneNumber(getCell(row, idx.phone)),
        postalCode: normalizePostalCode(getCell(row, idx.zip)),
        address: getCell(row, idx.address),
        category: getCell(row, idx.category),
        specialtyGenres: getCell(row, idx.specialtyGenres),
        exhibitorName: getCell(row, idx.exhibitorName),
        exhibitorNameSlide: getCell(row, idx.exhibitorNameSlide),
        boothName: getCell(row, idx.boothName),
        menuName: getCell(row, idx.menuName),
        advanceReservation: getCell(row, idx.advanceReservation),
        selfIntro: getCell(row, idx.selfIntro),
        shortPR: getCell(row, idx.shortPR),
        equipment: getCell(row, idx.equipment),
        snsLinks: parseSnsLinks(getCell(row, idx.sns)),
        photoUrl: getCell(row, idx.photoUrl)
      });
    }
  }
  
  if (matches.length > 0) {
    return {
      found: true,
      count: matches.length,
      list: matches
    };
  } else {
    return { found: false };
  }
} // searchRepeaterRows end

// ========================================
// キャンセルした方の行の見分け方
// ========================================
// 「申込データ」のA列（座席番号）にこの文字が入っている行は、キャンセルした方の行として扱う。
// 行の色は見ない（塗っても塗らなくてもよい）。「キャンセル（11/20）」のように続きがあってもよい。
const CANCELLED_MARK = 'キャンセル';

// A列のセルの値から、キャンセルした方の行か（「キャンセル」を含む）
function isCancelledSeatCell(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return text.indexOf(CANCELLED_MARK) > -1;
}

/**
 * 「申込データ」の firstRow 行目から numRows 行分について、キャンセルした方の行かを行ごとに返す（true/false の配列）。
 * 見るのはA列だけ。
 */
function readCancelledRowFlags(sheet, firstRow, numRows) {
  if (numRows < 1) return [];

  return sheet.getRange(firstRow, 1, numRows, 1).getValues().map(row => isCancelledSeatCell(row[0]));
}

// ========================================
// 出展者一覧取得（管理画面用）
// ========================================
function getExhibitorList(spreadsheetId) {
  try {
    const ss = SpreadsheetApp.openById(spreadsheetId || CONFIG.SPREADSHEET_ID);
    let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
    
    if (!sheet) return { success: false, error: 'シートが見つかりません', exhibitors: [] };
    
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return { success: true, exhibitors: [] };
    
    const headers = data[0];
    
    // 列インデックスを特定
    const getColIndex = (names) => {
      for (const name of names) {
        const idx = headers.indexOf(name);
        if (idx > -1) return idx;
      }
      return -1;
    };
    
    const idx = {
      rowNum: -1, // 行番号用（ループ内で設定）
      seatNumber: getColIndex(['座席番号']),
      submittedAt: getColIndex(['申込日時']),
      name: getColIndex(['氏名']),
      email: getColIndex(['メールアドレス']),
      exhibitorName: getColIndex(['出展名']),
      menuName: getColIndex(['出展メニュー']),
      advanceReservation: getColIndex(['事前予約']),
      selfIntro: getColIndex(['自己紹介']),
      shortPR: getColIndex(['一言PR']),
      boothName: getColIndex(['出展ブース']),
      photoUrl: getColIndex(['プロフィール写真']),
      sns: getColIndex(['SNS']),
      specialtyGenres: getColIndex(['得意ジャンル']),
      category: getColIndex(['出展カテゴリ']),
      exhibitorNameSlide: getColIndex(['スライド用出展名'])
    };
    
    const getCell = (row, colIdx) => {
      if (colIdx < 0 || colIdx >= row.length) return '';
      const val = row[colIdx];
      return val !== undefined && val !== null ? String(val).trim() : '';
    };
    
    const exhibitors = [];
    
    // キャンセルした方（A列に「キャンセル」）は一覧に出さない。
    // id は行インデックスのまま（確認メール再送・画像生成が行で指定するため、詰めずに飛ばす）
    const cancelled = readCancelledRowFlags(sheet, 2, data.length - 1);

    for (let i = 1; i < data.length; i++) {
      if (cancelled[i - 1]) continue;

      const row = data[i];
      const exhibitorName = getCell(row, idx.exhibitorName);
      
      // 出展名がない行はスキップ
      if (!exhibitorName) continue;
      
      exhibitors.push({
        id: i, // 行番号をIDとして使用
        seatNumber: getCell(row, idx.seatNumber),
        submittedAt: getCell(row, idx.submittedAt),
        name: getCell(row, idx.name),
        email: getCell(row, idx.email),
        exhibitorName: exhibitorName,
        menuName: getCell(row, idx.menuName),
        advanceReservation: getCell(row, idx.advanceReservation),
        selfIntro: getCell(row, idx.selfIntro),
        shortPR: getCell(row, idx.shortPR),
        boothName: getCell(row, idx.boothName),
        photoUrl: getCell(row, idx.photoUrl),
        snsLinks: parseSnsLinks(getCell(row, idx.sns)),
        specialtyGenres: getCell(row, idx.specialtyGenres),
        category: getCell(row, idx.category),
        exhibitorNameSlide: getCell(row, idx.exhibitorNameSlide)
      });
    }
    
    return { success: true, exhibitors: exhibitors };

  } catch (error) {
    console.error('getExhibitorList error:', error);
    return { success: false, error: error.message, exhibitors: [] };
  }
}

/**
 * 管理画面用の出展者一覧。氏名・メールアドレスを含むので、所有アカウントのトークンを確かめてから返す。
 */
function getExhibitorListForAdmin(params) {
  verifyAdminAccessToken(params.accessToken);

  const result = getExhibitorList(params.spreadsheetId);
  // 画像生成を同時に投げてよいことを管理画面へ知らせる印。
  // 画像生成をロックの中で動かしていた古いデプロイは返さないので、管理画面は1つずつ投げる
  result.parallelImages = true;
  return result;
}

// 誰でも見られる一覧に載せてよい項目（内容確認ページに出すもの）。
// 項目を足すときは、出展者本人以外に見えてよいものかを確かめること。
// 写真のURL（photoUrl）は入れない。申込時の写真は「氏名.jpg」という名前でDriveに保存しているので、ファイルIDから氏名が分かる
// 出展カテゴリ（category）は、出展者紹介でカテゴリごとに絞るために出す（申込フォームで選ぶ4種類のどれか）。
const PUBLIC_EXHIBITOR_FIELDS = [
  'id', 'seatNumber', 'exhibitorName', 'menuName', 'advanceReservation', 'selfIntro',
  'shortPR', 'snsLinks', 'specialtyGenres', 'category'
];

/** 公開してよい項目だけの出展者一覧。氏名・メールアドレス・申込日時などは入れない */
function getPublicExhibitorList(spreadsheetId) {
  const result = getExhibitorList(spreadsheetId);
  result.exhibitors = result.exhibitors.map(exhibitor => {
    const open = {};
    PUBLIC_EXHIBITOR_FIELDS.forEach(field => { open[field] = exhibitor[field]; });
    return open;
  });
  return result;
}

// ========================================
// 座席配置との連携（管理画面の「座席配置」用）
// ========================================
const SEAT_NUMBER_HEADER = '座席番号';

/**
 * 申込の行を見分けるキー。申込日時とメールアドレスから作る。
 *
 * 行番号は、行を消す・並べ替えると別の人を指してしまう。座席配置は何日もかけて直すので、
 * 行が動いても同じ人を指せるものが要る。メールアドレスそのものは座席配置に渡さない。
 */
function seatingApplicantKey(submittedAt, email) {
  const source = `${String(submittedAt || '').trim()}|${normalizeEmailAddress(email).toLowerCase()}`;
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, source, Utilities.Charset.UTF_8);
  return digest.slice(0, 10).map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

/** 「申込データ」を、見出し名で引ける形にして読む。同じキーの行には -2, -3 … を付けて区別する */
function readSeatingSheet(spreadsheetId) {
  if (!spreadsheetId) throw new Error('spreadsheetId is required');
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) throw new Error(`「${CONFIG.SHEET_NAME}」シートが見つかりません`);

  const values = sheet.getDataRange().getValues();
  const headers = (values[0] || []).map(h => String(h).trim());
  const cell = (row, header) => {
    const idx = headers.indexOf(header);
    const value = idx > -1 ? row[idx] : '';
    return value === undefined || value === null ? '' : String(value).trim();
  };

  const seen = {};
  const rows = values.slice(1).map((row, i) => {
    const base = seatingApplicantKey(cell(row, '申込日時'), cell(row, 'メールアドレス'));
    seen[base] = (seen[base] || 0) + 1;
    return {
      rowNumber: i + 2,
      key: seen[base] > 1 ? `${base}-${seen[base]}` : base,
      cancelled: isCancelledSeatCell(row[0]),
      get: header => cell(row, header)
    };
  }).filter(r => r.get('出展名'));

  return { sheet, headers, rows };
}

/**
 * 座席配置に必要な項目だけを返す。
 *
 * 氏名・連絡先・住所・LINEのIDは返さない。座席配置のデータは、設営スタッフへの共有やAIへの指示にも
 * 使われるため、もともと持たせないでおく。キャンセルした方（A列に「キャンセル」）は含めない。
 *
 * mentions は、備考・スタッフメモに氏名で書かれている、ほかの出展者（「山田花子さんの隣を希望」など）。
 * 氏名との照らし合わせはここで済ませ、「どの文章の何文字目に、どの申込の方が出てくるか」だけを渡す。
 */
function getSeatingApplicants(params) {
  verifyAdminAccessToken(params.accessToken);
  const rows = readSeatingSheet(params.spreadsheetId).rows.filter(r => !r.cancelled);
  const findMentions = seatingMentionFinder(rows);

  return {
    success: true,
    applicants: rows.map(r => ({
      key: r.key,
      seatNumber: r.get(SEAT_NUMBER_HEADER),
      exhibitorName: r.get('出展名'),
      category: r.get('出展カテゴリ'),
      boothName: r.get('出展ブース'),
      menuName: r.get('出展メニュー'),
      power: r.get('コンセント') === 'あり',
      extraChairs: parseInt(r.get('椅子追加'), 10) || 0,
      extraStaff: parseInt(r.get('参加人数追加オプション'), 10) || 0,
      equipment: r.get('ボディーブース持ち込み物品'),
      staffNote: r.get('スタッフメモ'),
      remarks: r.get('備考・質問'),
      mentions: findMentions(r)
    }))
  };
}

/** 席の相談が書かれていそうな文章か */
const SEATING_REQUEST_PATTERN = /席|隣|となり|近く|近い|そば|離|同じ|一緒|シェア|並び|並んで/;

/**
 * 備考・スタッフメモに氏名で出てくる、ほかの出展者を探す関数を作る。
 * 氏名そのもの（姓と名の間の空白は問わない）か、同じ姓の方がほかにいない「姓＋さん」を探す。
 */
function seatingMentionFinder(rows) {
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const people = rows.map(r => {
    const parts = r.get('氏名').split(/\s+/).filter(Boolean);
    return { key: r.key, full: parts.join(''), family: parts.length > 1 ? parts[0] : '' };
  });

  const targets = people.map(p => {
    const patterns = [];
    if (p.full.length >= 3) patterns.push(Array.from(p.full).map(escape).join('\\s*'));
    // 「林さん」が「小林さん」に当たらないよう、前が漢字のときは数えない
    if (p.family && people.filter(q => q.full.startsWith(p.family)).length === 1) {
      patterns.push(`(?<![一-龠々])${escape(p.family)}\\s*(?:さん|さま|様|氏)`);
    }
    return { key: p.key, pattern: patterns.length ? new RegExp(patterns.join('|')) : null };
  });

  return row => {
    const found = [];
    [['remarks', '備考・質問'], ['staffNote', 'スタッフメモ']].forEach(([field, header]) => {
      const text = row.get(header);
      if (!SEATING_REQUEST_PATTERN.test(text)) return;
      targets.forEach(t => {
        if (!t.pattern || t.key === row.key) return;
        const at = text.search(t.pattern);
        if (at >= 0) found.push({ key: t.key, field, at });
      });
    });
    return found;
  };
}

/**
 * 座席番号を「申込データ」へ書き込む。
 *
 * entries: [{ key, seatNumber, expected }]
 *   expected は、管理画面で確認したときにシートに入っていた値。いまの値と違えば、
 *   確認のあとに誰かが直したということなので、上書きせずに飛ばして知らせる。
 * キャンセルした方の行には書かない（書くと「キャンセル」の文字が消え、出展者に戻ってしまう）。
 */
function writeSeatNumbers(params) {
  verifyAdminAccessToken(params.accessToken);
  const entries = Array.isArray(params.entries) ? params.entries : [];
  if (entries.length === 0) throw new Error('書き込む座席番号がありません');

  const { sheet, headers, rows } = readSeatingSheet(params.spreadsheetId);
  const column = headers.indexOf(SEAT_NUMBER_HEADER) + 1;
  if (column < 1) throw new Error(`「${SEAT_NUMBER_HEADER}」の列が見つかりません`);

  const byKey = {};
  rows.forEach(r => { byKey[r.key] = r; });

  let written = 0;
  const skipped = [];
  entries.forEach(entry => {
    const row = byKey[entry.key];
    const name = row ? row.get('出展名') : String(entry.exhibitorName || '');
    const skip = reason => skipped.push({ key: entry.key, exhibitorName: name, reason });

    if (!row) return skip('シートに見つかりません');
    if (row.cancelled) return skip('キャンセルになっています');
    if (row.get(SEAT_NUMBER_HEADER) !== String(entry.expected || '').trim()) {
      return skip(`確認のあとに「${row.get(SEAT_NUMBER_HEADER) || '空欄'}」へ変わっています`);
    }

    // 「1-2」のような番号が日付に変わらないよう、文字列として入れる
    sheet.getRange(row.rowNumber, column).setNumberFormat('@').setValue(String(entry.seatNumber || '').trim());
    written++;
  });

  return { success: true, written, skipped };
}

// ========================================
// ブースごとの申込数（定員・残枠）
// ========================================
// 「出展ブース」列の定位置（addEventHeaderRow の並び）。見出しが見つからないときに使う
const EVENT_BOOTH_COLUMN_INDEX = 8;

/**
 * イベント用スプレッドシートの「申込データ」を、出展ブースごとに数える。
 *
 * 定員の判定と、申込フォームの残枠表示に使う。キャンセル待ちは別シートなので数えない。
 * キャンセルが出たら、A列に「キャンセル」と入れる（行を消す・別のシートへ移すのでもよい）と、その分の枠が空く。
 * シートに残っているのはブースの表示名（config.json の booths[].name）なので、名前ごとに返す。
 */
function countApplicationsByBooth(spreadsheetId) {
  const ss = SpreadsheetApp.openById(spreadsheetId || CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  const counts = {};
  if (!sheet || sheet.getLastRow() <= 1) return counts;

  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  const found = headers.indexOf('出展ブース');
  const col = (found > -1 ? found : EVENT_BOOTH_COLUMN_INDEX) + 1;

  const numRows = sheet.getLastRow() - 1;
  const cancelled = readCancelledRowFlags(sheet, 2, numRows);

  sheet.getRange(2, col, numRows, 1).getValues().forEach((row, i) => {
    if (cancelled[i]) return;

    const name = String(row[0] || '').trim();
    if (name) counts[name] = (counts[name] || 0) + 1;
  });
  return counts;
}

/**
 * 定員を設定したブースへの申込を、どう受け付けるか。'open'（通常）/ 'waitlist'（キャンセル待ち）/ 'closed'（受付終了）。
 *
 * 必ず doPost のスクリプトロックの中で呼ぶ（数えてから保存するまでに、ほかの申込を割り込ませない）。
 * フォームやWorkerで数えると、最後の1枠に同時に申し込んだ2人がどちらも通ってしまうため。
 * 定員（boothCapacity）と、満枠のときにキャンセル待ちを受けるか（waitlistEnabled）は、Workerが最新の設定から付けてくる。
 */
function resolveBoothCapacity(params) {
  const capacity = parseInt(params.boothCapacity, 10);
  if (!(capacity >= 0)) return 'open';

  const counts = countApplicationsByBooth(params.currentSpreadsheetId);
  const applied = counts[String(params.boothName || '').trim()] || 0;
  if (applied < capacity) return 'open';

  return params.waitlistEnabled === '1' ? 'waitlist' : 'closed';
}

// ========================================
// ワークショップブース（オプション）
// ========================================
/**
 * 時間帯の表記から、枠の識別子（開始時刻 "HH:MM"）を取り出す。
 * 「11:00〜12:30」→ "11:00"。先頭が時刻でないもの（「希望：…」や空欄）は空文字（＝押さえた枠ではない）。
 */
function workshopSlotKey(text) {
  const pad = (n) => ('0' + n).slice(-2);
  // 事務局がセルに「11:00」とだけ入力すると、スプレッドシートが時刻（Date）に変えてしまう
  if (Object.prototype.toString.call(text) === '[object Date]') {
    return isNaN(text.getTime()) ? '' : `${pad(text.getHours())}:${pad(text.getMinutes())}`;
  }
  const m = String(text || '').trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? `${pad(m[1])}:${m[2]}` : '';
}

/**
 * 「申込データ」でワークショップの時間帯を押さえている出展者を、時間帯ごとに返す。{ "11:00": ["出展名"] }
 * 時刻で始まる行だけを数える（キャンセル待ちの「希望：…」は数えない）。
 * キャンセルした方の行（A列に「キャンセル」）は、時間帯が残っていても数えない。
 * 事務局が行を消す・時間帯を空欄にするのでも、その枠が空く。
 */
function listWorkshopReservations(spreadsheetId) {
  const ss = SpreadsheetApp.openById(spreadsheetId || CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  const reservations = {};
  if (!sheet || sheet.getLastRow() <= 1) return reservations;

  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  const slotIdx = headers.indexOf(WORKSHOP_SLOT_HEADER);
  if (slotIdx < 0) return reservations; // まだ誰もワークショップを申し込んでいない（列が無い）
  const nameIdx = headers.indexOf('出展名');

  const numRows = sheet.getLastRow() - 1;
  const slots = sheet.getRange(2, slotIdx + 1, numRows, 1).getValues();
  const names = nameIdx > -1 ? sheet.getRange(2, nameIdx + 1, numRows, 1).getValues() : [];
  const cancelled = readCancelledRowFlags(sheet, 2, numRows);

  slots.forEach((row, i) => {
    if (cancelled[i]) return;

    const key = workshopSlotKey(row[0]);
    if (!key) return;
    const name = names[i] ? String(names[i][0] || '').trim() : '';
    (reservations[key] = reservations[key] || []).push(name);
  });
  return reservations;
}

/**
 * Workerが付けてきたワークショップの申込内容。申し込んでいなければ null。
 * { slot: "11:00", label: "11:00〜12:30", fee: 3000 }
 */
function readWorkshopRequest(params) {
  const slot = workshopSlotKey(params.workshopSlot);
  if (!slot) return null;

  const fee = parseInt(params.workshopFee, 10);
  return {
    slot: slot,
    label: String(params.workshopLabel || slot).trim(),
    fee: Number.isFinite(fee) && fee >= 0 ? fee : 0
  };
}

// 選んだ時間帯が、もう埋まっているか。doPost のスクリプトロックの中で呼ぶ（数えてから保存するまでに割り込ませない）
function isWorkshopSlotTaken(spreadsheetId, slot) {
  const taken = (listWorkshopReservations(spreadsheetId)[slot] || []).length;
  return taken >= WORKSHOP_SLOT_CAPACITY;
}

// シートの「ワークショップ時間帯」列に入れる値。押さえた枠は「11:00〜12:30」、キャンセル待ちの希望は「希望：11:00〜12:30」
function formatWorkshopSlotCell(data) {
  if (!data.workshop) return '';
  return data.workshop.reserved ? data.workshop.label : WORKSHOP_WISH_PREFIX + data.workshop.label;
}

/**
 * 確認メール・LINE・管理者メールに出す「ワークショップブース」の行。申し込んでいなければ null。
 * キャンセル待ちの希望は、時間帯を押さえていないことが分かるように書く。
 */
function describeWorkshop(data) {
  const workshop = data.workshop;
  if (!workshop) return null;
  if (workshop.reserved) {
    return { reserved: true, label: 'ワークショップブース', value: `${workshop.label}（${Number(workshop.fee).toLocaleString()}円）` };
  }
  return { reserved: false, label: 'ワークショップブース（ご希望）', value: `${workshop.label} ※時間帯は未確保です` };
}

/**
 * 既存シートに、ワークショップの2列（時間帯・料金）の見出しを補う。
 * 定位置は anchorHeader の右隣から（イベント用は「スライド用出展名」、マスターDBは「申込区分」）。
 */
function ensureWorkshopHeaders(sheet, anchorHeader) {
  try {
    if (sheet.getLastRow() === 0) return;

    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    if (headers.indexOf(WORKSHOP_SLOT_HEADER) > -1) return;

    const anchorIdx = headers.indexOf(anchorHeader);
    const col = anchorIdx > -1 ? anchorIdx + 2 : lastCol + 1;
    sheet.getRange(1, col, 1, 2).setValues([[WORKSHOP_SLOT_HEADER, WORKSHOP_FEE_HEADER]]);
  } catch (e) {
    console.warn('Failed to add workshop headers: ' + e.message);
  }
}


// SNSリンク文字列（"Type: URL\nType: URL" または単純なURL）をパース
// 返り値: [{type, url}, ...] の配列（同一タイプの複数エントリも全て保持）
function parseSnsLinks(str) {
  const result = [];
  if (!str || str === 'なし' || str === '（形式エラー）') return result;

  const lines = str.split('\n');
  lines.forEach(line => {
    line = line.trim();
    if (!line) return;

    // "Type: URL" 形式かチェック
    const colonIdx = line.indexOf(': ');
    if (colonIdx > 0 && !line.startsWith('http')) {
      const type = line.slice(0, colonIdx);
      const url = line.slice(colonIdx + 2);
      if (url) result.push({ type, url });
    } else {
      // URLのみの場合、ドメインからタイプを推定
      const url = line;
      let type = 'HP';
      if (url.includes('instagram.com') || url.includes('instagr.am')) type = 'Instagram';
      else if (url.includes('facebook.com') || url.includes('fb.com')) type = 'Facebook';
      else if (url.includes('ameblo.jp') || url.includes('ameba.jp')) type = 'Ameblo';
      else if (url.includes('note.com') || url.includes('note.mu')) type = 'note';
      else if (url.includes('lin.ee') || url.includes('line.me')) type = '公式LINE';
      else if (url.includes('youtube.com') || url.includes('youtu.be')) type = 'YouTube';
      else if (url.includes('tiktok.com')) type = 'TikTok';
      else if (url.includes('twitter.com') || url.includes('x.com')) type = 'X(Twitter)';
      else if (url.includes('lit.link')) type = 'lit.link';
      else if (url.includes('linktr.ee')) type = 'Linktree';
      result.push({ type, url });
    }
  });
  return result;
}

// POSTされた内容を1つのオブジェクトにまとめる（JSONで届いたものは展開して重ねる）
function parsePostParams(e) {
  const params = e.parameter || {};
  if (!e.postData || !e.postData.contents) return params;

  try {
    return { ...params, ...JSON.parse(e.postData.contents) };
  } catch (err) {
    // JSONパースエラー時は無視（通常のparamsのみ使用）
    console.warn('JSON parse error:', err);
    return params;
  }
}

/**
 * スライド・画像を作る action を処理して結果を返す。該当しない action なら null。
 *
 * doPost のスクリプトロックの外で呼ぶ。1回に数十秒かかるため、ロックの中で動かすと、
 * その間に届いた申込がロック待ち（30秒）で失敗し、画像生成どうしも同時に動かせない。
 * どれも申込データを読むだけで書き換えないので、ロックは要らない。
 */
function handleSlideAction(params) {
  switch (params.action) {
    // 画像生成アクション
    case 'generate_image': {
      const { templateId, exhibitorData, imageType, options } = params;
      if (!templateId || !exhibitorData || !imageType) {
        throw new Error('templateId, exhibitorData, imageType are required');
      }
      return generateExhibitorImage(templateId, exhibitorData, imageType, options || {});
    }

    // 一括画像生成アクション
    case 'generate_batch_images': {
      const { templateId, exhibitorIds, imageType, spreadsheetId, options } = params;
      if (!templateId || !imageType) {
        throw new Error('templateId, imageType are required');
      }
      return generateBatchImages(templateId, exhibitorIds || [], imageType, spreadsheetId, options || {});
    }

    // スライドテンプレート作成アクション
    case 'create_slide_template': {
      if (!params.templateType) throw new Error('templateType is required');
      return createSlideTemplatePresentation(params.templateType);
    }

    // スライド結合アクション
    case 'combine_presentations': {
      const { presentationIds, title } = params;
      if (!presentationIds || !Array.isArray(presentationIds)) {
        throw new Error('presentationIds array is required');
      }
      return combinePresentations(presentationIds, title || '結合されたスライド');
    }

    case 'combine_presentations_init':
      return combinePresentationsInit(params.title || '結合されたスライド', params.sourceId);

    case 'combine_presentations_append':
      return combinePresentationsAppend(params.targetId, params.presentationIds, params.slideIds);

    case 'combine_presentations_cleanup':
      return combinePresentationsCleanup(params.targetId);

    default:
      return null;
  }
}

const DRIVE_READ_ACTIONS = ['get_folder_images', 'list_image_folders', 'get_image_jpeg'];

/**
 * Driveの中身を返す action を処理して結果を返す。該当しない action なら null。
 *
 * 申込時の写真は「氏名.jpg」という名前で保存しているので、フォルダの一覧から氏名が分かる。
 * 所有アカウントのトークンを確かめてから応じる。
 */
function handleDriveReadAction(params) {
  if (DRIVE_READ_ACTIONS.indexOf(params.action) < 0) return null;
  verifyAdminAccessToken(params.accessToken);

  // 指定フォルダ内の画像をスキャンしてリストを返す（内容確認ページに載せる画像を探す）
  if (params.action === 'get_folder_images') {
    if (!params.folderId) throw new Error('folderId is required');
    // nocache=1 でキャッシュを素通しし、追加直後の画像もその場で拾えるようにする
    return getFolderImagesList(params.folderId, params.nocache === '1');
  }

  // 確認サイト参照先の候補フォルダ一覧を返す（管理画面用）
  if (params.action === 'list_image_folders') {
    return listImageFolders();
  }

  // Drive上の画像をJPEGへ変換してBase64で返す（SNS投稿用）
  // InstagramはJPEGしか受け付けないため、PNGで作った画像を変換する
  if (!params.fileId) throw new Error('fileId is required');
  return getImageAsJpegBase64(params.fileId);
}

// データ受信 (doPost)
function doPost(e) {
  const params = parsePostParams(e);

  try {
    const slideResult = handleSlideAction(params);
    if (slideResult) {
      return ContentService
        .createTextOutput(JSON.stringify(slideResult))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 出展者一覧（管理画面用。氏名・メールアドレスを含む）
    if (params.action === 'get_exhibitors') {
      return ContentService
        .createTextOutput(JSON.stringify(getExhibitorListForAdmin(params)))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // Driveの中身（画像フォルダの一覧・画像の変換）
    const driveResult = handleDriveReadAction(params);
    if (driveResult) {
      return ContentService
        .createTextOutput(JSON.stringify(driveResult))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 座席配置に使う出展者データ（読むだけなので、申込の受付を待たせないようロックの外で返す）
    if (params.action === 'get_seating_applicants') {
      return ContentService
        .createTextOutput(JSON.stringify(getSeatingApplicants(params)))
        .setMimeType(ContentService.MimeType.JSON);
    }
  } catch (error) {
    return ContentService
      .createTextOutput(JSON.stringify({ success: false, error: error.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000); // 30秒ロック
    
    // スプレッドシート作成アクション
    if (params.action === 'create_spreadsheet') {
      const name = params.name;
      if (!name) throw new Error('Spreadsheet name is required');
      
      const newSs = SpreadsheetApp.create(name);
      
      // デフォルトシートをリネーム（または削除して新規作成）
      // ここでは最初のシートを「申込データ」にする
      const firstSheet = newSs.getSheets()[0];
      firstSheet.setName(CONFIG.SHEET_NAME);
      
      // ヘッダー追加（イベント用：座席番号列あり）
      addEventHeaderRow(firstSheet);
      
      // 権限設定（必要であれば）
      // newSs.addEditor(CONFIG.ADMIN_EMAIL);
      
      return ContentService
        .createTextOutput(JSON.stringify({ 
          success: true, 
          spreadsheetId: newSs.getId(),
          spreadsheetUrl: newSs.getUrl()
        }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    
    // GASプロジェクトの自己更新アクション（管理画面のデプロイボタン）
    if (params.action === 'self_update') {
      const result = selfUpdateFromRepo(params.accessToken);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 申込時自動返信メールの再送アクション（管理画面用）
    // 確認メールには電話番号・住所も載り、テスト送信では宛先を自由に選べるので、所有者だけに限る
    if (params.action === 'resend_confirmation_email') {
      verifyAdminAccessToken(params.accessToken);
      const result = resendConfirmationEmails(params.spreadsheetId, params.rowIds, params.testEmail);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // LINE管理アプリへ送り直す申込者（管理画面用）
    if (params.action === 'get_line_manager_targets') {
      const result = getLineManagerTargets(params);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 座席配置で決めた座席番号を「申込データ」へ書き込む（管理画面用）
    if (params.action === 'write_seat_numbers') {
      const result = writeSeatNumbers(params);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // キャンセル待ちの一覧（管理画面用）
    if (params.action === 'get_waitlist') {
      const result = getWaitlistEntries(params);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // キャンセル待ちの繰り上げ：申込データへ移し、料金・振込先入りの案内を送る（管理画面用）
    if (params.action === 'promote_waitlist') {
      const result = promoteWaitlistEntries(params);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 一斉メール：マスターDBの過去出展者一覧（管理画面用）
    if (params.action === 'get_mail_recipients') {
      const result = getMailRecipients(params.accessToken, params.spreadsheetId, params.applicationStart);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 一斉メール：任意の件名・本文で送信（管理画面用）
    if (params.action === 'send_custom_email') {
      const result = sendCustomEmails(params);
      return ContentService
        .createTextOutput(JSON.stringify(result))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // ここから下は申込フォームからの送信として処理する。
    // 満枠のブースへの申込は、Workerが action=apply_waitlist を付けて送ってくる（キャンセル待ち）。
    // action にしてあるのは、キャンセル待ちに対応していない古いデプロイが受け取ったとき、
    // 下の「未対応のアクション」で止めるため。通常の申込として受けると、振込先入りの確認メールが届いてしまう。
    // 定員を設定したブースへの申込は、Workerが action=apply_limited を付けて送ってくる（ここで数えて決める）。
    let isWaitlist = params.action === ACTION_APPLY_WAITLIST;
    // ワークショップの時間帯を押さえる申込は action=apply_workshop（定員の判定も同じようにする）。
    const isLimited = params.action === ACTION_APPLY_LIMITED || params.action === ACTION_APPLY_WORKSHOP;

    // action付きの未知のリクエストが申込として扱われると、意味の分からない
    // エラー（Invalid Booth ID など）になるうえ、条件次第ではゴミ行の保存や
    // 誤ったメール送信につながる。デプロイ済みバージョンが古くてアクションが
    // 無い場合もここに来るので、何が起きているか分かる形で止める。
    if (params.action && !isWaitlist && !isLimited) {
      throw new Error(
        `未対応のアクションです: ${params.action}。`
        + 'Apps Scriptのデプロイ済みバージョンが古い可能性があります'
        + '（エディタの「デプロイを管理」から新バージョンをデプロイしてください）'
      );
    }

    // 定員に達していれば、キャンセル待ちにする（受け付けない設定なら、画像の保存もせずにここで返す）
    if (isLimited) {
      const capacityStatus = resolveBoothCapacity(params);
      if (capacityStatus === 'closed') {
        return ContentService
          .createTextOutput(JSON.stringify({
            success: false,
            code: ERROR_CODE_BOOTH_FULL,
            error: 'お選びのブースは満枠のため、受付を終了しました。'
          }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      isWaitlist = capacityStatus === 'waitlist';
    }

    // ワークショップブース（オプション）。出展が確定する申込だけ、選んだ時間帯を押さえる。
    // 先に埋まっていたら、画像も保存せずに返す（申込者は別の時間帯を選んで申し込み直す）。
    // キャンセル待ちは押さえずに、希望として残す（空きの数には入れない）。
    const workshopRequest = readWorkshopRequest(params);
    if (workshopRequest && !isWaitlist && isWorkshopSlotTaken(params.currentSpreadsheetId, workshopRequest.slot)) {
      return ContentService
        .createTextOutput(JSON.stringify({
          success: false,
          code: ERROR_CODE_WORKSHOP_SLOT_TAKEN,
          error: `お選びのワークショップの時間帯（${workshopRequest.label}）は、受付を終了しました。`
        }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 画像アップロード処理
    // 画像の失敗で申込ごと落とさない。Drive保存に失敗しても申込は受け付け、
    // 「画像だけ未登録」であることを管理者・申込者の双方に伝える。
    let profileImageUrl = params.profileImageUrl || ''; // 既存のURLがあればそれを使用
    let imageUploadError = params.imageUploadError || ''; // フロント／Worker側で既に失敗している場合

    if (params.profileImageBase64) {
       // 新しい画像がアップロードされた場合は上書き
       try {
         profileImageUrl = saveImageToDrive(
           params.profileImageBase64,
           params.profileImageMimeType,
           params.profileImageName,
           params.eventName,
           params.name
         );
         imageUploadError = '';
       } catch (imageError) {
         console.error('Image upload failed (continuing without image):', imageError);
         imageUploadError = `Driveへの保存に失敗: ${imageError.message}`;
       }
    }

    // 前回の写真を引き継ぐ申込で、その写真がもう開けないときは「未登録」として扱い、公式LINEで送っていただく。
    // 開けないURLを「登録済み」で残すと、画像を作るときまで誰も気づけず、次回の申込にも引き継がれてしまう。
    if (profileImageUrl && profileImageUrl === params.profileImageUrl && !canOpenProfilePhoto(profileImageUrl)) {
      imageUploadError = imageUploadError || `前回の写真を開けません ${profileImageUrl}`;
      profileImageUrl = '';
    }

    // データの整理
    const data = {
      submittedAt: new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }),
      ...params,
      profileImageUrl: profileImageUrl,
      imageUploadError: imageUploadError,
      imageUploadOk: !!profileImageUrl,
      // 「09012345678」のような数字だけの入力でも、シート・メール・LINEで先頭0が残るように
      phoneNumber: normalizePhoneNumber(params.phoneNumber),
      postalCode: normalizePostalCode(params.postalCode),
      waitlist: isWaitlist,
      // reserved: 時間帯を押さえた（出展確定）/ false: キャンセル待ちの希望
      workshop: workshopRequest ? { ...workshopRequest, reserved: !isWaitlist } : null
    };

    // 料金再計算 (改ざん防止)
    // キャンセル待ちでも計算して合計金額の列に残す（繰り上げ後に確認メールを再送するとき、この金額を使う）。
    // 申込者への案内には金額を載せない。
    const calculationResult = calculatePrice(data);
    
    // スプレッドシート保存 (二重保存)
    saveToSpreadsheet(data, calculationResult, params.currentSpreadsheetId, params.databaseSpreadsheetId, params.eventName);
    // ロックを離す前に書き込みを確定させる。次の申込が定員を数えるときに、この行が見えているように
    SpreadsheetApp.flush();

    // 申込者へ確認メール送信
    sendConfirmationEmail(data, calculationResult);
    
    // 管理者へメール通知
    sendAdminEmail(data, calculationResult);

    // 確認メールと同じ内容のLINEメッセージ（送信はWorkerが行う）。
    // 組み立てに失敗しても申込は成功扱い（Workerは要約版のメッセージに切り替える）。
    let lineMessage = '';
    try {
      lineMessage = buildLineConfirmationText(data, calculationResult);
    } catch (lineError) {
      console.error('Failed to build LINE confirmation text:', lineError);
    }
    
    // imageStatus は申込フォーム側で「公式LINEへ画像を送ってください」の案内を出すために使う
    return ContentService
      .createTextOutput(JSON.stringify({
        success: true,
        waitlist: isWaitlist,
        totalFee: calculationResult.totalFee,
        imageStatus: data.imageUploadOk ? 'ok' : 'missing',
        imageStatusText: formatImageUploadStatus(data),
        lineMessage: lineMessage
      }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    return ContentService
      .createTextOutput(JSON.stringify({ success: false, error: error.message }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

// Google Driveに画像保存
function saveImageToDrive(base64Data, mimeType, fileName, eventName, applicantName) {
  try {
    // フォルダ取得（リトライ処理付き）
    let rootFolder;
    const maxRetries = 3;
    
    for (let i = 0; i < maxRetries; i++) {
        try {
            rootFolder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
            break; // 成功したらループを抜ける
        } catch (e) {
            console.warn(`Retry ${i+1}/${maxRetries} failed to get root folder: ${e.message}`);
            if (i === maxRetries - 1) throw e; // 最後のリトライで失敗したらエラーを投げる
            Utilities.sleep(1000); // 1秒待機
        }
    }
    
    // イベント名フォルダの取得または作成
    let targetFolder;
    if (eventName) {
      // フォルダ検索
      const folders = rootFolder.getFoldersByName(eventName);
      if (folders.hasNext()) {
        targetFolder = folders.next();
      } else {
        targetFolder = rootFolder.createFolder(eventName);
        // 新規作成したフォルダを「リンクを知っている全員が閲覧可」に設定
        try {
          targetFolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        } catch (sharingError) {
          console.warn('Failed to set sharing on folder: ' + sharingError.message);
        }
      }
    } else {
      targetFolder = rootFolder; // イベント名がない場合はルートに保存
    }

    const decodedBlob = Utilities.base64Decode(base64Data);
    
    // ファイル名を「氏名.拡張子」または「氏名_元ファイル名」に変更
    let newFileName = fileName;
    if (applicantName) {
      // 拡張子を取得
      const ext = fileName.includes('.') ? fileName.split('.').pop() : 'jpg';
      newFileName = `${applicantName}.${ext}`;
    }

    // Blob作成
    const blob = Utilities.newBlob(decodedBlob, mimeType, newFileName);
    
    // 保存
    const file = targetFolder.createFile(blob);
    
    // 公開設定（リンクを知っている人全員）
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (sharingError) {
      console.warn('Failed to set sharing on file: ' + sharingError.message);
    }
    
    // 埋め込み用直リンクURLを返す
    return `https://lh3.googleusercontent.com/d/${file.getId()}`;
    
  } catch (e) {
    console.error('Image save error:', e);
    const errorDetail = (e.stack || e.toString());
    throw new Error('画像の保存に失敗しました。詳細: ' + e.message + ' (' + errorDetail + ')');
  }
}

// 料金計算
function calculatePrice(data) {
  let total = 0;
  
  // ブース特定
  const boothInfo = CONFIG.BOOTHS[data.boothId];
  if (!boothInfo) throw new Error('Invalid Booth ID');
  
  // 会員判定
  const isMember = data.isMember === '1';
  
  // ブース料金
  // 会員は早割適用外（通常価格）
  let isEarlyBird = data.isEarlyBird === '1';
  if (isMember) {
    isEarlyBird = false;
  }
  
  const boothPrice = isEarlyBird ? boothInfo.earlyBird : boothInfo.regular;
  total += boothPrice;
  
  // 追加スタッフ
  const extraStaff = parseInt(data.extraStaff || 0);
  total += extraStaff * CONFIG.UNIT_PRICES.staff;
  
  // 追加椅子
  const extraChairs = parseInt(data.extraChairs || 0);
  total += extraChairs * CONFIG.UNIT_PRICES.chair;
  
  // 電源
  if (data.usePower === '1') {
    total += CONFIG.UNIT_PRICES.power;
  }
  
  // 懇親会
  const partyCount = parseInt(data.partyCount || 0);
  total += partyCount * CONFIG.UNIT_PRICES.party;

  // ワークショップブース（料金はWorkerが最新の設定から付けてくる）。
  // キャンセル待ちの希望も含める（合計金額の列は「繰り上げ時の合計」。申込者には金額を案内しない）
  const workshopFee = data.workshop ? data.workshop.fee : 0;
  total += workshopFee;

  // 会員割引
  if (isMember) {
    total -= CONFIG.MEMBER_DISCOUNT;
  }

  return {
    totalFee: total,
    breakdown: {
      booth: boothPrice,
      staff: extraStaff * CONFIG.UNIT_PRICES.staff,
      chairs: extraChairs * CONFIG.UNIT_PRICES.chair,
      power: data.usePower === '1' ? CONFIG.UNIT_PRICES.power : 0,
      party: partyCount * CONFIG.UNIT_PRICES.party,
      workshop: workshopFee,
      memberDiscount: isMember ? -CONFIG.MEMBER_DISCOUNT : 0
    }
  };
}

// スプレッドシート保存（二重保存対応）
function saveToSpreadsheet(data, calculationResult, currentSsId, databaseSsId, eventName) {
  // 1. 今回のイベント用シートへ保存（座席番号列あり、元ファイル名なし）
  //    キャンセル待ちは別シートに分け、出展者一覧・入金確認の対象に混ざらないようにする
  const targetId = currentSsId || CONFIG.SPREADSHEET_ID;
  const eventSheetName = data.waitlist === true ? CONFIG.WAITLIST_SHEET_NAME : CONFIG.SHEET_NAME;
  saveToEventSpreadsheet(targetId, data, calculationResult, eventSheetName);
  
  // 2. マスターデータベースへ保存（座席番号列なし、開催回あり）
  const masterId = databaseSsId || CONFIG.SPREADSHEET_ID;
  
  if (masterId && masterId !== targetId) {
     saveToMasterSpreadsheet(masterId, data, calculationResult, eventName || '');
  }
}

// イベント用スプレッドシートへの保存処理（座席番号列あり）
function saveToEventSpreadsheet(spreadsheetId, data, calculationResult, sheetName) {
  try {
    const ss = SpreadsheetApp.openById(spreadsheetId);
    const targetSheetName = sheetName || CONFIG.SHEET_NAME;
    let sheet = ss.getSheetByName(targetSheetName);

    // シートがなければ作成
    if (!sheet) {
      // 末尾に足す（先頭に入ると、開いたときに「申込データ」ではなくこちらが出てしまう）
      sheet = ss.insertSheet(targetSheetName, ss.getSheets().length);
      addEventHeaderRow(sheet);
    }
    
    // ヘッダー行確認
    if (sheet.getLastRow() === 0) {
       addEventHeaderRow(sheet);
    }
    ensureImageStatusHeader(sheet);
    ensureSlideNameHeader(sheet);
    ensureWorkshopHeaders(sheet, 'スライド用出展名');
    ensureTextColumnFormat(sheet);

    // 参加人数追加オプション（追加人数のみ、0〜2）
    const additionalStaff = parseInt(data.extraStaff) || 0;

    // データ行追加（座席番号列を含む、元ファイル名なし）
    appendApplicationRow(sheet, [
      '',                                          // 座席番号（運営が後で入力）
      data.submittedAt,                            // 申込日時
      data.name,                                   // 氏名
      data.furigana,                               // フリガナ
      data.email,                                  // メールアドレス
      data.phoneNumber || '',                      // 電話番号
      data.category || '',                         // 出展カテゴリ
      data.exhibitorName,                          // 出展名
      data.boothName,                              // 出展ブース
      data.menuName,                               // 出展メニュー
      data.equipment || '',                        // ボディーブース持ち込み物品
      data.shortPR,                                // 一言PR
      data.selfIntro,                              // 自己紹介
      formatSnsLinks(data.snsLinks),               // SNS
      data.photoPermission,                        // 写真掲載可否
      data.profileImageUrl || '',                  // プロフィール写真
      additionalStaff,                             // 参加人数追加オプション
      data.usePower === '1' ? 'あり' : 'なし',    // コンセント
      data.extraChairs || 0,                       // 椅子追加
      data.partyAttend || '欠席',                  // 懇親会出欠
      data.partyCount || 0,                        // 懇親会人数
      data.secondaryPartyAttend || '欠席',         // 二次会出欠
      data.secondaryPartyCount || 0,               // 二次会人数
      data.isMember === '1' ? 'はい' : 'いいえ',  // 協会会員
      data.stampRallyPrize || 'ない',              // 景品提供
      data.prizeContent || '',                     // 景品内容
      data.postalCode || '',                       // 郵便番号
      data.address,                                // 住所
      data.notes || '',                            // 備考・質問
      '',                                          // スタッフメモ（空欄）
      calculationResult.totalFee,                  // 合計金額
      '',                                          // 入金確認（空欄）
      '',                                          // 入金日（空欄）
      data.lineUserId || '',                       // LINE UserID
      data.lineDisplayName || '',                  // LINE DisplayName
      data.specialtyGenres || '',                  // 得意ジャンル
      data.advanceReservation || '不可',           // 事前予約
      formatLineLinkStatus(data),                  // LINE連携状態（空欄で届いた原因の切り分け用）
      formatImageUploadStatus(data),               // 画像アップロード状態（未登録なら公式LINEで回収）
      String(data.exhibitorNameSlide || '').replace(/\r\n?/g, '\n'), // スライド用出展名（改行位置の指定があるときだけ）
      formatWorkshopSlotCell(data),                // ワークショップ時間帯（キャンセル待ちは「希望：…」）
      data.workshop ? data.workshop.fee : ''       // ワークショップ料金（合計金額に含まれている額）
    ]);
  } catch (e) {
    console.error(`Failed to save to event spreadsheet ${spreadsheetId}:`, e);
  }
}

// マスターDB用スプレッドシートへの保存処理（座席番号列なし、開催回あり）
function saveToMasterSpreadsheet(spreadsheetId, data, calculationResult, eventName) {
  try {
    const ss = SpreadsheetApp.openById(spreadsheetId);
    let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
    
    // シートがなければ作成
    if (!sheet) {
      sheet = ss.insertSheet(CONFIG.SHEET_NAME);
      addHeaderRow(sheet);
    }
    
    // ヘッダー行確認
    if (sheet.getLastRow() === 0) {
       addHeaderRow(sheet);
    }
    ensureImageStatusHeader(sheet);
    ensureSlideNameHeader(sheet);
    ensureApplicationTypeHeader(sheet);
    ensureWorkshopHeaders(sheet, '申込区分');
    ensureTextColumnFormat(sheet);
    
    // 参加人数追加オプション（追加人数のみ、0〜2）
    const additionalStaff = parseInt(data.extraStaff) || 0;
    
    // データ行追加（座席番号列なし、開催回あり）
    appendApplicationRow(sheet, [
      eventName || '',                             // 開催回（イベント名）
      data.submittedAt,                            // 申込日時
      data.name,                                   // 氏名
      data.furigana,                               // フリガナ
      data.email,                                  // メールアドレス
      data.phoneNumber || '',                      // 電話番号
      data.category || '',                         // 出展カテゴリ
      data.exhibitorName,                          // 出展名
      data.boothName,                              // 出展ブース
      data.menuName,                               // 出展メニュー
      data.equipment || '',                        // ボディーブース持ち込み物品
      data.shortPR,                                // 一言PR
      data.selfIntro,                              // 自己紹介
      formatSnsLinks(data.snsLinks),               // SNS
      data.photoPermission,                        // 写真掲載可否
      data.profileImageUrl || '',                  // プロフィール写真
      additionalStaff,                             // 参加人数追加オプション
      data.usePower === '1' ? 'あり' : 'なし',    // コンセント
      data.extraChairs || 0,                       // 椅子追加
      data.partyAttend || '欠席',                  // 懇親会出欠
      data.partyCount || 0,                        // 懇親会人数
      data.secondaryPartyAttend || '欠席',         // 二次会出欠
      data.secondaryPartyCount || 0,               // 二次会人数
      data.isMember === '1' ? 'はい' : 'いいえ',  // 協会会員
      data.stampRallyPrize || 'ない',              // 景品提供
      data.prizeContent || '',                     // 景品内容
      data.postalCode || '',                       // 郵便番号
      data.address,                                // 住所
      data.notes || '',                            // 備考・質問
      '',                                          // スタッフメモ（空欄）
      calculationResult.totalFee,                  // 合計金額
      '',                                          // 入金確認（空欄）
      '',                                          // 入金日（空欄）
      data.lineUserId || '',                       // LINE UserID
      data.lineDisplayName || '',                  // LINE DisplayName
      data.specialtyGenres || '',                  // 得意ジャンル
      data.advanceReservation || '不可',           // 事前予約
      formatLineLinkStatus(data),                  // LINE連携状態（空欄で届いた原因の切り分け用）
      formatImageUploadStatus(data),               // 画像アップロード状態（未登録なら公式LINEで回収）
      String(data.exhibitorNameSlide || '').replace(/\r\n?/g, '\n'), // スライド用出展名（改行位置の指定があるときだけ）
      data.waitlist === true ? WAITLIST_LABEL : '',  // 申込区分（キャンセル待ちのときだけ）
      formatWorkshopSlotCell(data),                // ワークショップ時間帯（キャンセル待ちは「希望：…」）
      data.workshop ? data.workshop.fee : ''       // ワークショップ料金（合計金額に含まれている額）
    ]);
  } catch (e) {
    console.error(`Failed to save to master spreadsheet ${spreadsheetId}:`, e);
  }
}

/**
 * 既存シートに「画像アップロード状態」列の見出しを補う。
 *
 * ヘッダー行は新規シート作成時にしか書かれないため、運用中のシートでは
 * 値だけが入って見出しが空になってしまう。運営が列の意味を追えるようにする。
 */
function ensureImageStatusHeader(sheet) {
  try {
    if (sheet.getLastRow() === 0) return;

    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    if (headers.indexOf('画像アップロード状態') > -1) return;

    // 定位置は「LINE連携状態」の隣。見つからない古いシートは末尾に追加する。
    const lineIdx = headers.indexOf('LINE連携状態');
    const col = lineIdx > -1 ? lineIdx + 2 : lastCol + 1;
    sheet.getRange(1, col).setValue('画像アップロード状態');
  } catch (e) {
    console.warn('Failed to add image status header: ' + e.message);
  }
}

/**
 * 既存シートに「スライド用出展名」列の見出しを補う（定位置は「画像アップロード状態」の隣）。
 *
 * 出展名に改行位置の指定があるときだけ、改行入りの表記をこの列に入れる。
 * 出展名の列は1行のまま（SNS投稿文・メール件名などで使うため）。
 */
function ensureSlideNameHeader(sheet) {
  try {
    if (sheet.getLastRow() === 0) return;

    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    if (headers.indexOf('スライド用出展名') > -1) return;

    const imageIdx = headers.indexOf('画像アップロード状態');
    const col = imageIdx > -1 ? imageIdx + 2 : lastCol + 1;
    sheet.getRange(1, col).setValue('スライド用出展名');
  } catch (e) {
    console.warn('Failed to add slide name header: ' + e.message);
  }
}

/**
 * マスターDBに「申込区分」列の見出しを補う（定位置は「スライド用出展名」の隣）。
 *
 * キャンセル待ちの申込もマスターDBには残す（次回の申込で前回の内容を呼び出せるように）。
 * 出展した申込と区別できるよう、キャンセル待ちの行だけこの列に「キャンセル待ち」と入れる。
 */
function ensureApplicationTypeHeader(sheet) {
  try {
    if (sheet.getLastRow() === 0) return;

    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    if (headers.indexOf('申込区分') > -1) return;

    const slideNameIdx = headers.indexOf('スライド用出展名');
    const col = slideNameIdx > -1 ? slideNameIdx + 2 : lastCol + 1;
    sheet.getRange(1, col).setValue('申込区分');
  } catch (e) {
    console.warn('Failed to add application type header: ' + e.message);
  }
}

// マスターDB用ヘッダー行（開催回列あり）
function addHeaderRow(sheet) {
  sheet.appendRow([
    '開催回', '申込日時', '氏名', 'フリガナ', 'メールアドレス', '電話番号',
    '出展カテゴリ', '出展名', '出展ブース', '出展メニュー', 'ボディーブース持ち込み物品', '一言PR', '自己紹介',
    'SNS', '写真掲載可否', 'プロフィール写真', '参加人数追加オプション', 'コンセント', '椅子追加',
    '懇親会出欠', '懇親会人数', '二次会出欠', '二次会人数', '協会会員',
    '景品提供', '景品内容', '郵便番号', '住所', '備考・質問',
    'スタッフメモ', '合計金額', '入金確認', '入金日', 'LINEユーザーID', 'LINE表示名',
    '得意ジャンル', '事前予約', 'LINE連携状態', '画像アップロード状態', 'スライド用出展名', '申込区分',
    WORKSHOP_SLOT_HEADER, WORKSHOP_FEE_HEADER
  ]);
}

// 新規イベント用ヘッダー行（座席番号を含む、元ファイル名なし）
function addEventHeaderRow(sheet) {
  sheet.appendRow([
    '座席番号',  // ★運営が後で入力
    '申込日時', '氏名', 'フリガナ', 'メールアドレス', '電話番号',
    '出展カテゴリ', '出展名', '出展ブース', '出展メニュー', 'ボディーブース持ち込み物品', '一言PR', '自己紹介',
    'SNS', '写真掲載可否', 'プロフィール写真', '参加人数追加オプション', 'コンセント', '椅子追加',
    '懇親会出欠', '懇親会人数', '二次会出欠', '二次会人数', '協会会員',
    '景品提供', '景品内容', '郵便番号', '住所', '備考・質問',
    'スタッフメモ', '合計金額', '入金確認', '入金日', 'LINEユーザーID', 'LINE表示名',
    '得意ジャンル', '事前予約', 'LINE連携状態', '画像アップロード状態', 'スライド用出展名',
    WORKSHOP_SLOT_HEADER, WORKSHOP_FEE_HEADER
  ]);
}

/**
 * LINE連携の状態を人が読める文字列にする。
 *
 * 申込フォーム側から lineLinkStatus（linked / unlinked / error）が送られてくる。
 * LINEユーザーIDが空で届いたとき、それがどの段階で失敗したのかを後から追えるようにする。
 */
function formatLineLinkStatus(data) {
  if (data.lineUserId) return '連携済み';

  const status = data.lineLinkStatus || '不明';
  const detail = data.lineLinkError ? `: ${data.lineLinkError}` : '';

  if (status === 'unlinked') return '未連携（LINE未ログイン）';
  if (status === 'error') return `未連携（取得エラー${detail}）`;
  return `未連携（${status}${detail}）`;
}

/**
 * 画像アップロードの状態を人が読める文字列にする。
 *
 * 画像が登録できていない申込は、後から公式LINEで写真を受け取る必要がある。
 * どの申込に対応が必要かをシート・メールから一目で分かるようにする。
 */
function formatImageUploadStatus(data) {
  if (data.profileImageUrl) return '登録済み';

  // 失敗理由にはスタックトレースが混ざることがある。
  // シートやメールに流し込むので1行に潰し、長すぎるものは切り詰める（詳細は実行ログに残る）。
  let reason = '';
  if (data.imageUploadError) {
    const oneLine = String(data.imageUploadError).replace(/\s+/g, ' ').trim();
    reason = `: ${oneLine.length > 120 ? oneLine.slice(0, 120) + '…' : oneLine}`;
  }
  return `未登録（要LINE回収${reason}）`;
}

// 管理者へメール通知（HTMLメール）
function sendAdminEmail(data, calculationResult) {
  // LINE情報が取れていない申込は件名で分かるようにする（後追いの案内が必要なため）
  const linkPrefix = data.lineUserId ? '' : '【LINE未連携】';
  // 画像が登録できなかった申込も件名で分かるようにする（公式LINEで写真を受け取る必要があるため）
  const imagePrefix = data.profileImageUrl ? '' : '【画像未登録】';
  // キャンセル待ちは入金確認・座席の対象外。件名の先頭で分かるようにする
  const isWaitlist = data.waitlist === true;
  const waitlistPrefix = isWaitlist ? '【キャンセル待ち】' : '';
  const subject = `${waitlistPrefix}${imagePrefix}${linkPrefix}【出展申込】${data.name}様 (${data.exhibitorName})`;
  const waitlistNote = isWaitlist
    ? `
★満枠のブースへの申込のため、キャンセル待ちとして受け付けました。
　スプレッドシートの「${CONFIG.WAITLIST_SHEET_NAME}」シートに保存しています（出展者一覧・入金確認の対象外）。
　申込者には、振込先・金額を載せないキャンセル待ちの確認メールを送っています。
　繰り上げる場合は、行を「${CONFIG.SHEET_NAME}」シートへ移してから、管理画面で確認メールを再送してください（振込先入りの案内が届きます）。
`
    : '';
  // ワークショップ。キャンセル待ちの希望は時間帯を押さえていないので、繰り上げ時に空きを確かめる必要がある
  const workshop = describeWorkshop(data);
  const workshopNote = data.workshop && !data.workshop.reserved
    ? `
★ワークショップブースは「希望」として記録しました（時間帯は未確保・空きの数には入れていません）: ${data.workshop.label}
　繰り上げで割り当てる場合は、シートの「${WORKSHOP_SLOT_HEADER}」列の「${WORKSHOP_WISH_PREFIX}」を消して「${data.workshop.label}」の形にしてから再送してください。
`
    : '';

  // テキスト版（HTMLが表示できないクライアント用）
  const textBody = `
新しい出展申込がありました。
${waitlistNote}${workshopNote}
■ 申込者情報
お名前: ${data.name}
ふりがな: ${data.furigana}
電話番号: ${data.phoneNumber || '-'}
郵便番号: ${data.postalCode || '-'}
ご住所: ${data.address}
メールアドレス: ${data.email}
LINE名: ${data.lineDisplayName || '-'}
協会会員: ${data.isMember === '1' ? 'はい' : 'いいえ'}

■ 出展情報
出展名: ${data.exhibitorName}
カテゴリ: ${data.category}
得意ジャンル: ${data.specialtyGenres || '未選択'}
ブース: ${data.boothName}
持ち込み物品: ${data.equipment || 'なし'}
出展メニュー名:
${data.menuName}
事前予約: ${data.advanceReservation || '不可'}
自己紹介:
${data.selfIntro}
一言PR: ${data.shortPR}
写真掲載許可: ${data.photoPermission}

■ カタログ掲載画像
状態: ${formatImageUploadStatus(data)}
${data.profileImageUrl
  ? `画像URL: ${data.profileImageUrl}`
  : `※画像が登録できていません。申込者には「公式LINEへ出展名を添えて画像を送ってください」と案内済みです。
　 届かない場合はこちらから催促してください（出展名: ${data.exhibitorName}）。`}

■ オプション
追加スタッフ: ${data.extraStaff || 0}名
追加椅子: ${data.extraChairs || 0}脚
電源: ${data.usePower === '1' ? 'あり' : 'なし'}${workshop ? `
${workshop.label}: ${workshop.value}` : ''}

■ SNSリンク
${formatSnsLinks(data.snsLinks)}

■ 企画・協会
スタンプラリー景品: ${data.stampRallyPrize || 'ない'}
景品内容: ${data.prizeContent || '-'}

■ 懇親会・二次会
懇親会: ${data.partyAttend || '欠席'} ${data.partyCount ? `(${data.partyCount}名)` : ''}
二次会: ${data.secondaryPartyAttend || '欠席'} ${data.secondaryPartyCount ? `(${data.secondaryPartyCount}名)` : ''} ※現場徴収

■ 備考
${data.notes || 'なし'}

■ 料金
${isWaitlist ? '繰り上げ時の合計（申込者には未案内）' : '合計'}: ¥${calculationResult.totalFee.toLocaleString()}

申込日時: ${data.submittedAt}
  `.trim();

  // HTMLテンプレートを読み込み
  const template = HtmlService.createTemplateFromFile('admin_mail_template');
  template.data = data;
  template.calculationResult = calculationResult;
  template.snsLinksFormatted = formatSnsLinks(data.snsLinks);
  template.imageStatusText = formatImageUploadStatus(data);
  template.isWaitlist = isWaitlist;
  template.waitlistSheetName = CONFIG.WAITLIST_SHEET_NAME;
  template.sheetName = CONFIG.SHEET_NAME;
  template.workshop = workshop;
  template.workshopNote = workshopNote.trim();
  
  // 料金内訳の表示用リスト作成
  const breakdownList = buildFeeBreakdownList(data, calculationResult);

  template.breakdownList = breakdownList;
  template.isMember = data.isMember === '1';

  const htmlBody = template.evaluate().getContent();
  
  GmailApp.sendEmail(CONFIG.ADMIN_EMAIL, subject, textBody, {
    name: 'ぶち癒やしフェスタin東京事務局',
    htmlBody: htmlBody
  });
}

/**
 * 申込者へ確認メールを送る。
 *
 * recipientOverride は管理画面からのテスト再送用。指定した場合も本文はそのままに、
 * 宛先だけを差し替える（申込者に届かない状態で内容を確認できるようにする）。
 */
function sendConfirmationEmail(data, calculationResult, recipientOverride) {
  // 会員かどうか
  const isMember = data.isMember === '1';
  // キャンセル待ちには金額・振込先・振込期限を一切載せない（誤って入金されるのを防ぐため）。
  // 繰り上げが決まったら、行を「申込データ」へ移して再送すると通常の案内が届く。
  const isWaitlist = data.waitlist === true;
  // キャンセル待ちから繰り上げて出展が確定した方（管理画面の「キャンセル待ち」タブから送る）
  const isPromoted = !isWaitlist && data.promoted === true;
  
  // テンプレート用のデータを準備（フィールド名をテンプレートの期待する形式に変換）
  const formData = {
    'お名前': data.name,
    'ふりがな': data.furigana,
    '電話番号': data.phoneNumber || '',
    '郵便番号': data.postalCode || '',
    'ご住所': data.address,
    'メールアドレス': data.email,
    '協会会員': isMember ? 'はい' : 'いいえ',
    '出展名（セラピスト名／屋号）': data.exhibitorName,
    '出展カテゴリ': data.category,
    '得意ジャンル': data.specialtyGenres || '',
    '出展ブース': data.boothName,
    '持ち込み物品': data.equipment || '',
    '出展メニュー名': data.menuName,
    '事前予約': data.advanceReservation || '不可',
    '自己紹介': data.selfIntro,
    '一言PR': data.shortPR,
    '写真掲載許可': data.photoPermission,
    'プロフィール写真URL': data.profileImageUrl || '',
    'SNSリンク': formatSnsLinks(data.snsLinks),
    '追加スタッフ': data.extraStaff || 0,
    '追加椅子': data.extraChairs || 0,
    'コンセント使用': data.usePower === '1' ? 'あり' : 'なし',
    'スタンプラリー景品': data.stampRallyPrize || 'ない',
    '景品内容': data.prizeContent || '',
    '懇親会の出欠': data.partyAttend || '欠席',
    '懇親会参加人数': data.partyCount || 0,
    '二次会の出欠': data.secondaryPartyAttend || '欠席',
    '二次会参加人数': data.secondaryPartyCount || 0,
    '備考': data.notes || ''
  };
  // ワークショップブース（申し込んだときだけ行を出す）
  const workshop = describeWorkshop(data);

  
  // 料金内訳の表示用リスト作成
  const breakdownList = buildFeeBreakdownList(data, calculationResult);

  // HTMLテンプレートを読み込み
  const template = HtmlService.createTemplateFromFile('mail_template');
  template.formData = formData;
  template.calculationResult = calculationResult;
  template.breakdownList = breakdownList; // 追加
  template.isMember = isMember;
  template.CONFIG = CONFIG;
  // 画像が登録できなかった場合、公式LINEでの送付をお願いする案内を出す
  template.imageUploadOk = !!data.profileImageUrl;
  template.exhibitorName = data.exhibitorName || '';
  template.isWaitlist = isWaitlist;
  template.isPromoted = isPromoted;
  template.promotedMessage = PROMOTED_MESSAGE;
  template.workshop = workshop;

  // HTMLを評価
  const htmlBody = template.evaluate().getContent();
  
  // テキスト版（HTMLが表示できないクライアント用）
  let memberMessage = '';
  if (isMember) {
    memberMessage = '\n※アーキエンジェルハピネス協会会員様は早割適用外となりますが、会員様特別割引（-2,000円）を適用しております。\n';
  }

  // 画像が登録できなかった場合の案内（公式LINEへ出展名を添えて送っていただく）
  let imageMessage = '';
  if (!data.profileImageUrl) {
    imageMessage = `
━━━━━━━━━━━━━━━━━━━━
⚠️ お写真のご送付のお願い
━━━━━━━━━━━━━━━━━━━━
システムの不具合により、プロフィールのお写真のみ登録できておりません。
お申し込み自体は正常に受け付けておりますのでご安心ください。

お手数ですが、お写真は下記の公式LINEへ直接お送りください。
${CONFIG.OFFICIAL_LINE_URL}

★その際、必ず下記の出展名をお書き添えください。
　出展名: ${data.exhibitorName}
━━━━━━━━━━━━━━━━━━━━
`;
  }

  const applicationSummary = `■ お申し込み内容
お名前: ${data.name}
ふりがな: ${data.furigana}
ご住所: ${data.address}
メールアドレス: ${data.email}
出展名: ${data.exhibitorName}
出展ブース: ${data.boothName}${isWaitlist ? '（キャンセル待ち）' : ''}${workshop ? `
${workshop.label}: ${workshop.value}` : ''}
出展メニュー: ${data.menuName}`;

  const textBody = isWaitlist ? `
${data.name} 様

この度は「ぶち癒やしフェスタin東京」へのお申し込み、誠にありがとうございます。
お選びいただいたブースは満枠のため、キャンセル待ちとしてお申し込みを受け付けました。

━━━━━━━━━━━━━━━━━━━━
■ キャンセル待ちについて
━━━━━━━━━━━━━━━━━━━━
・現時点では出展は確定しておりません。
・お振り込みは不要です。このメールでは振込先のご案内はしておりません。
・空きが出た場合は、事務局より公式LINEまたはメールでご連絡いたします。
・繰り上げで出展が決まりましたら、そのときに改めてお支払いについてご案内いたします。
━━━━━━━━━━━━━━━━━━━━
${imageMessage}
${applicationSummary}

詳細はHTML版メールをご確認ください。

-----
ぶち癒やしフェスタin東京 事務局
Email: ${CONFIG.REPLY_TO_EMAIL}
  `.trim() : `
${data.name} 様

この度は「ぶち癒やしフェスタin東京」へのお申し込み、誠にありがとうございます。
${isPromoted ? `${PROMOTED_MESSAGE}
お支払いについて、以下のとおりご案内いたします。` : '以下の内容でお申し込みを受け付けました。'}
${imageMessage}
${applicationSummary}

■ 料金
合計: ¥${calculationResult.totalFee.toLocaleString()}
${memberMessage}
━━━━━━━━━━━━━━━━━━━━
✅ お振り込み後のご連絡は【不要】です
━━━━━━━━━━━━━━━━━━━━
入金は事務局が随時オンラインで確認しています。
期限を過ぎても確認できない場合のみ、事務局からご連絡します。
事務局から連絡がなければ、無事に届いています。ご安心ください。

詳細はHTML版メールをご確認ください。

-----
ぶち癒やしフェスタin東京 事務局
Email: ${CONFIG.REPLY_TO_EMAIL}
  `.trim();
  
  // メール送信
  const subject = isWaitlist
    ? `【ぶち癒やしフェスタin東京】キャンセル待ちのお申し込みを受け付けました`
    : isPromoted
      ? `【ぶち癒やしフェスタin東京】キャンセル待ち繰り上げ・出展確定のご案内`
      : `【ぶち癒やしフェスタin東京】お申し込みありがとうございます`;
  
  const recipient = recipientOverride || data.email;

  GmailApp.sendEmail(recipient, subject, textBody, {
    name: 'ぶち癒やしフェスタin東京事務局',
    replyTo: CONFIG.REPLY_TO_EMAIL,
    htmlBody: htmlBody
  });
}

/**
 * 確認メール・管理者メール・LINEメッセージ共通の料金内訳（0円の項目は出さない）。
 */
function buildFeeBreakdownList(data, calculationResult) {
  return [
    { item: '出展ブース料', price: calculationResult.breakdown.booth },
    { item: '追加スタッフ (×' + (data.extraStaff || 0) + ')', price: calculationResult.breakdown.staff },
    { item: '追加椅子 (×' + (data.extraChairs || 0) + ')', price: calculationResult.breakdown.chairs },
    { item: '電源使用料', price: calculationResult.breakdown.power },
    { item: '懇親会費 (×' + (data.partyCount || 0) + ')', price: calculationResult.breakdown.party },
    { item: workshopFeeLabel(data), price: calculationResult.breakdown.workshop || 0 },
    { item: '会員様特別割引', price: calculationResult.breakdown.memberDiscount || 0 }
  ].filter(item => item.price !== 0);
}

// 料金内訳に出すワークショップの項目名（キャンセル待ちの希望は、管理者メールの「繰り上げ時の合計」にだけ出る）
function workshopFeeLabel(data) {
  if (!data.workshop) return 'ワークショップブース';
  return data.workshop.reserved
    ? `ワークショップブース（${data.workshop.label}）`
    : `ワークショップブース（希望：${data.workshop.label}・未確保）`;
}

// LINEのテキストメッセージは5000文字まで。絵文字などで数え方がずれても収まるよう余裕を持たせる
const LINE_TEXT_LIMIT = 4800;
const LINE_DIVIDER = '━━━━━━━━━━';

/**
 * 確認メールと同じ内容を、LINEのテキストメッセージ1通で読める形に組み立てる。
 * 送信はWorker（Messaging APIのpush）が行う。ここは本文を作るだけ。
 *
 * 金額・内訳はメールと同じ calculationResult / buildFeeBreakdownList から作り、食い違わないようにする。
 * スマホの吹き出しは横幅が狭いため、表は使わず「見出し＋1項目1行」で並べ、
 * 改行を含む項目（メニュー・自己紹介など）は見出しの次の行から書く。
 * 公式LINE自身から届くメッセージなので、メールの「公式LINEまで」は「このトークへ」と言い換える。
 * プロフィール写真は画像ではなくURLで載せる（タップで開ける）。
 */
function buildLineConfirmationText(data, calculationResult) {
  const notes = String(data.notes || '').trim();
  let text = composeLineConfirmationText(data, calculationResult, notes);

  // 1通に収まらないときは、長くなり得る自由記述（備考）を削って収める
  if (text.length > LINE_TEXT_LIMIT && notes) {
    const suffix = '…（続きはメールでご確認ください）';
    const room = Math.max(0, notes.length - (text.length - LINE_TEXT_LIMIT) - suffix.length);
    text = composeLineConfirmationText(data, calculationResult, notes.slice(0, room) + suffix);
  }
  return text.length > LINE_TEXT_LIMIT ? text.slice(0, LINE_TEXT_LIMIT - 1) + '…' : text;
}

function composeLineConfirmationText(data, calculationResult, notes) {
  const isMember = data.isMember === '1';
  // キャンセル待ちには金額・振込先・振込期限を一切載せない（誤って入金されるのを防ぐため）
  const isWaitlist = data.waitlist === true;
  const value = (v) => String(v === undefined || v === null ? '' : v).trim();
  const yen = (n) => `${Number(n).toLocaleString()}円`;
  const out = [];
  const section = (title) => out.push('', LINE_DIVIDER, title, LINE_DIVIDER);
  const item = (label, v) => out.push(`${label}：${value(v) || '未入力'}`);
  // 改行を含む項目は、見出しの次の行から書く
  const block = (label, v) => out.push('', `▼${label}`, value(v) || '未入力');

  out.push(`${value(data.name)} 様`);
  out.push('');
  out.push('この度は「ぶち癒やしフェスタin東京」へのお申し込み、誠にありがとうございます。');
  if (isWaitlist) {
    out.push('お選びいただいたブースは満枠のため、キャンセル待ちとしてお申し込みを受け付けました。');
    section('⏳ キャンセル待ちについて');
    out.push('・現時点では出展は確定しておりません。');
    out.push('・お振り込みは不要です。このメッセージでは振込先のご案内はしておりません。');
    out.push('・空きが出た場合は、事務局よりこのトークまたはメールでご連絡いたします。');
    out.push('・繰り上げで出展が決まりましたら、そのときに改めてお支払いについてご案内いたします。');
  } else if (data.promoted === true) {
    out.push(PROMOTED_MESSAGE);
    out.push('お支払いについて、以下のとおりご案内いたします。');
  } else {
    out.push('以下の内容でお申し込みを受け付けました。');
  }

  // 振込の案内は下の方にあるため、やることと「振込後の連絡は不要」を冒頭で先に伝える
  // （確認メール mail_template.html の「このあとの流れ」と同じ内容）
  if (!isWaitlist) {
    section('📌 このあとの流れ');
    out.push('① 出展料をお振り込みください（金額・期限・振込先は、下記「出展料のお振り込み」をご覧ください）。');
    out.push('② お振り込み後のご連絡は【不要】です。');
    out.push('③ 期限を過ぎても入金が確認できない場合のみ、事務局からご連絡します。事務局から連絡がなければ、無事に届いています。');
  }

  if (!data.profileImageUrl) {
    section('⚠️ お写真のご送付のお願い');
    out.push('システムの不具合により、プロフィールのお写真のみ登録できておりません。');
    out.push('お申し込み自体は正常に受け付けておりますのでご安心ください。');
    out.push('');
    out.push('お手数ですが、お写真はこのトークへ直接お送りください。');
    out.push(`その際、必ず出展名「${value(data.exhibitorName)}」をお書き添えください。`);
  }

  // --- お申し込み内容 ---
  section('■ お申し込み内容');
  item('お名前', data.name);
  item('ふりがな', data.furigana);
  item('電話番号', data.phoneNumber);
  item('郵便番号', data.postalCode);
  item('ご住所', data.address);
  item('メールアドレス', data.email);
  item('協会会員', isMember ? 'はい' : 'いいえ');

  out.push('');
  item('出展名', data.exhibitorName);
  item('出展カテゴリ', data.category);
  if (value(data.specialtyGenres)) item('得意ジャンル', data.specialtyGenres);
  item('出展ブース', isWaitlist ? `${value(data.boothName)}（キャンセル待ち）` : data.boothName);
  if (value(data.equipment)) item('持ち込み物品', data.equipment);
  item('事前予約', data.advanceReservation || '不可');

  block('出展メニュー名', data.menuName);
  block('自己紹介', data.selfIntro);
  block('一言PR', data.shortPR);

  out.push('');
  item('写真掲載許可', data.photoPermission);
  if (data.profileImageUrl) block('プロフィール写真', data.profileImageUrl);

  block('SNSリンク', formatSnsLinks(data.snsLinks));

  const extraStaff = parseInt(data.extraStaff, 10) || 0;
  const extraChairs = parseInt(data.extraChairs, 10) || 0;
  out.push('', '▼オプション');
  item('参加人数追加', extraStaff ? `${extraStaff}名` : 'なし');
  item('椅子追加', extraChairs ? `${extraChairs}脚` : 'なし');
  item('コンセント', data.usePower === '1' ? 'あり' : 'なし');
  const workshop = describeWorkshop(data);
  if (workshop) item(workshop.label, workshop.value);

  out.push('');
  const prize = data.stampRallyPrize || 'ない';
  item('スタンプラリー景品', value(data.prizeContent) ? `${prize}（${value(data.prizeContent)}）` : prize);
  const partyAttend = data.partyAttend || '欠席';
  const secondaryAttend = data.secondaryPartyAttend || '欠席';
  item('懇親会', partyAttend === '出席' ? `出席（${data.partyCount || 0}名）` : partyAttend);
  item('二次会', secondaryAttend === '出席' ? `出席（${data.secondaryPartyCount || 0}名）` : secondaryAttend);

  if (notes) block('備考', notes);

  // 料金〜当日・準備のご案内は、出展が確定した方向けの内容（キャンセル待ちには出さない）
  if (!isWaitlist) {
    // --- 料金 ---
    section('■ 料金内訳');
    buildFeeBreakdownList(data, calculationResult).forEach(row => {
      out.push(`${row.item}：${yen(row.price)}`);
    });
    out.push('――――――');
    out.push(`お振込金額合計：${yen(calculationResult.totalFee)}`);
    if (isMember) {
      out.push('');
      out.push(`※アーキエンジェルハピネス協会会員様は早割価格の適用外となりますが、代わりに会員様特別割引（-${Number(CONFIG.MEMBER_DISCOUNT).toLocaleString()}円）を適用いたしました。`);
    }
    if (secondaryAttend === '出席') {
      out.push('');
      out.push(`※二次会（${data.secondaryPartyCount || 0}名）の費用は、当日現場にて直接徴収させていただきます。`);
    }

    // --- お振込 ---
    section('■ 出展料のお振り込み');
    out.push('上記「お振込金額合計」の金額を、お申し込み後【1週間以内】に下記口座へお振り込みください。');
    out.push('イベント開催日の一ヶ月前を切ってからのお申し込みの場合は、【3日以内】のお振り込みをお願いいたします。');
    out.push('', '▼お振込先');
    CONFIG.BANK_ACCOUNT.forEach(([label, v]) => out.push(`${label}：${v}`));
    out.push('');
    CONFIG.BANK_ACCOUNT_NOTES.forEach(note => out.push(note));
    out.push('');
    out.push('・ご入金確認をもって、正式な出展確定とさせていただきます。');
    out.push('・お振込み名義がお申込者名と異なる場合は、事前にこのトークでご連絡ください。');

    // 振込後の連絡は不要の案内（確認メール mail_template.html・申込フォーム apply/ と同じ文面）。
    // 事務局は入金を随時確認しており、「振り込みました」の連絡への対応が手間になるため、見出しにして目立たせる。
    section('✅ お振り込み後のご連絡は【不要】です');
    out.push('・入金は事務局が随時オンラインで確認しています。');
    out.push('・期限を過ぎても確認できない場合のみ、事務局からご連絡します。');
    out.push('・事務局から連絡がなければ、無事に届いています。ご安心ください。');
    out.push('・振込明細（振込完了画面のスクショ）は領収書の代わりになります。別途の領収書は発行しておりませんので、保管しておいてください。');
    out.push('');
    out.push('📩 このトークへのご連絡が必要なのは、この3つだけです');
    out.push('・振込名義が申込者名と違うとき（振り込む前に）');
    out.push('・期限までに振り込めないとき（入金予定日をお知らせください）');
    out.push('・キャンセルするとき');

    // --- キャンセル ---
    section('■ キャンセルポリシー');
    out.push('・開催日の1ヶ月前から：出展料の50％');
    out.push('・開催日の2週間前から：出展料の100％');
    out.push('・上記以前：振込手数料を差し引いた全額を返金いたします。');
    out.push('※キャンセルの場合は、必ずこのトークでご連絡ください。');

    // --- 当日・準備のご案内 ---
    section('■ 当日・準備のご案内');
    out.push('☆スタンプラリーの景品');
    out.push('ご提供いただける方は、当日朝、受付横でお渡しください。');
    out.push('・割引券や無料券はNGとさせていただきます。');
    out.push('・できましたら3つほど物品のご提供にご協力ください。');
    out.push('・テーブルNo.や出展名（セラピスト名）の入った名刺やチラシなどを入れていただけると助かります。');
    out.push('・お客様が選びやすいよう、中身が見える形でのご提供をお願いいたします。');
    out.push('');
    out.push('☆チラシ置き場');
    out.push('会場に出展者様用のチラシ置き場をご用意します。テーブルNo.を記載の上ご利用ください。');
    out.push('余ったチラシは、イベント終了後に忘れずにお持ち帰りください（残っているものは破棄となります）。');
    out.push('');
    out.push('☆テーブル配置');
    out.push('イベント10日前を目安に決定し、決まりましたらこの公式LINEでご案内いたします。');
    out.push('');
    out.push('☆飲食物を販売される方へ');
    out.push('・試食・試飲を予定されている方は、事前にこのトークで事務局までお知らせください。');
    out.push('・日持ちのしない食品（賞味期限・消費期限が1〜3日以内のもの）を販売される方は、台東区保健所へ必要な営業届をご提出いただき、営業届の控えまたはコピーを、このトークで事務局までお送りください。');
    out.push('ご不明な点は、このトークでお問い合わせください。');
    if (partyAttend === '出席') {
      out.push('');
      out.push('☆懇親会');
      out.push('お席・お料理の予約の都合上、4日前からキャンセル料100％が発生いたします。あらかじめご了承くださいませ。');
    }
  }

  // --- 変更 ---
  section('■ 申込内容の変更について');
  out.push('お申し込みいただいた内容（ブース・メニュー・写真・オプション等）は、原則としてお申し込み後の変更を承っておりません。');
  out.push('なお、主催者側の不備やシステム障害等による場合は、この限りではございません。その際はこのトークでお知らせください。');

  out.push('');
  out.push('ご不明な点は、このトークへお気軽にお問い合わせください（お名前と出展名をお書き添えください）。');
  out.push('');
  out.push(`同じ内容を、ご登録のメールアドレス${value(data.email) ? `（${value(data.email)}）` : ''}にもお送りしています。`);
  out.push('');
  out.push('ぶち癒やしフェスタin東京 事務局');
  out.push('https://sites.google.com/view/buchiiyashi');

  return out.join('\n');
}

// ========================================
// 確認メールの再送（管理画面用）
// ========================================

// 1回のリクエストで再送できる上限。doPost のロックを長時間握らないための保険。
const RESEND_MAX_PER_REQUEST = 20;

/**
 * スプレッドシートの申込行をもとに、申込時と同じ確認メールを再送する。
 *
 * 申込フォームから届いた生データは残っていないため、シートに保存された内容から
 * data / calculationResult を組み立て直して sendConfirmationEmail に渡す。
 *
 * @param {string} spreadsheetId 対象スプレッドシートID（省略時は CONFIG.SPREADSHEET_ID）
 * @param {Array<number>} rowIds getExhibitorList が返す id（＝シートの行インデックス）
 * @param {string} testEmail 指定するとこのアドレスへ送る（申込者には届かない）
 * @return {{success: boolean, results: Array}}
 */
function resendConfirmationEmails(spreadsheetId, rowIds, testEmail) {
  try {
    const targets = (rowIds || [])
      .map(id => parseInt(id, 10))
      .filter(id => Number.isFinite(id) && id > 0);

    if (targets.length === 0) {
      return { success: false, error: '再送する出展者が選択されていません', results: [] };
    }
    if (targets.length > RESEND_MAX_PER_REQUEST) {
      return {
        success: false,
        error: `一度に再送できるのは${RESEND_MAX_PER_REQUEST}件までです（${targets.length}件が指定されました）`,
        results: []
      };
    }

    const override = String(testEmail || '').trim();
    if (override && !isValidEmail(override)) {
      return { success: false, error: `テスト送信先のメールアドレスが正しくありません: ${override}`, results: [] };
    }

    // 送信途中で日次上限に当たると「一部だけ届いた」状態になるため、先に残数を確認する
    let remainingQuota = null;
    try {
      remainingQuota = MailApp.getRemainingDailyQuota();
    } catch (quotaError) {
      console.warn('Failed to read mail quota: ' + quotaError.message);
    }
    if (remainingQuota !== null && remainingQuota < targets.length) {
      return {
        success: false,
        error: `本日の送信可能数が足りません（残り${remainingQuota}件 / 再送${targets.length}件）。時間をおいて再度お試しください。`,
        results: []
      };
    }

    const ss = SpreadsheetApp.openById(spreadsheetId || CONFIG.SPREADSHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
    if (!sheet) {
      return { success: false, error: 'シートが見つかりません', results: [] };
    }

    // 表示どおりの文字列で扱う（郵便番号の先頭0や日時の書式をそのまま再現するため）
    const values = sheet.getDataRange().getDisplayValues();
    if (values.length <= 1) {
      return { success: false, error: '申込データがありません', results: [] };
    }

    const headers = values[0].map(h => String(h).trim());
    const results = [];

    targets.forEach(rowId => {
      let exhibitorName = '';
      try {
        if (rowId >= values.length) {
          throw new Error('該当する申込データが見つかりません（一覧を読み込み直してください）');
        }

        const data = buildApplicationDataFromRow(headers, values[rowId]);
        exhibitorName = data.exhibitorName || data.name || `${rowId}行目`;

        if (!data.email) {
          throw new Error('メールアドレスが登録されていません');
        }
        if (!override && !isValidEmail(data.email)) {
          throw new Error(`メールアドレスの形式が正しくありません: ${data.email}`);
        }

        // ブース名が定義と一致しないと boothId を復元できず、確認メール側の料金計算が
        // "Invalid Booth ID" で落ちる。どの行のどのブース名が問題なのかを分かるようにする。
        if (!data.boothId) {
          throw new Error(`出展ブース「${data.boothName || '（空欄）'}」がブース定義（CONFIG.BOOTHS）と一致しません`);
        }

        const calculationResult = rebuildCalculationResult(data);
        const recipient = override || data.email;
        sendConfirmationEmail(data, calculationResult, recipient);

        results.push({
          rowId: rowId,
          exhibitorName: exhibitorName,
          registeredEmail: data.email,
          sentTo: recipient,
          isTest: !!override,
          success: true
        });
      } catch (rowError) {
        console.error(`Resend failed for row ${rowId}:`, rowError);
        results.push({
          rowId: rowId,
          exhibitorName: exhibitorName,
          success: false,
          error: rowError.message
        });
      }
    });

    return {
      success: true,
      total: results.length,
      succeeded: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      results: results
    };

  } catch (error) {
    console.error('resendConfirmationEmails error:', error);
    return { success: false, error: error.message, results: [] };
  }
}

// ========================================
// キャンセル待ちの繰り上げ（管理画面用）
// ========================================

// 1回のリクエストで繰り上げられる上限。doPost のロックを長時間握らないための保険。
const PROMOTE_MAX_PER_REQUEST = 10;

// マスターDBの「申込区分」列に入れる値（キャンセル待ちから繰り上げて出展が確定した申込）
const PROMOTED_LABEL = '繰り上げ';

// 繰り上げの案内（確認メール・LINE）の冒頭に入れる文
const PROMOTED_MESSAGE = 'キャンセル待ちでお申し込みいただいていたブースに空きが出ましたので、繰り上げにより出展が確定いたしました。';

/**
 * キャンセル待ちの行を見分けるキー（申込日時・メールアドレス・出展名）。
 *
 * 行番号は、繰り上げで行を消すたびにずれる。管理画面で一覧を読んだあとに
 * 別の行が動いても、選んだ人とは別の人を繰り上げてしまわないよう、行の中身で探す。
 */
function waitlistRowKey(headers, row) {
  const cell = (name) => {
    const idx = headers.indexOf(name);
    return idx > -1 && idx < row.length ? String(row[idx] || '').trim() : '';
  };
  return [cell('申込日時'), cell('メールアドレス'), cell('出展名')].join('\t');
}

/**
 * 「キャンセル待ち」シートの一覧（管理画面で繰り上げる人を選ぶため）。
 *
 * 連絡先を返すので、一斉メールと同じく所有アカウント本人のトークンがあるときだけ応じる。
 * 繰り上げ前に枠の空きを確かめられるよう、「申込データ」のブースごとの件数も返す。
 */
function getWaitlistEntries(params) {
  try {
    verifyAdminAccessToken(params.accessToken);

    const ss = SpreadsheetApp.openById(params.spreadsheetId || CONFIG.SPREADSHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.WAITLIST_SHEET_NAME);
    const boothCounts = countApplicationsByBooth(params.spreadsheetId);
    if (!sheet || sheet.getLastRow() <= 1) {
      return { success: true, entries: [], boothCounts: boothCounts };
    }

    const values = sheet.getDataRange().getDisplayValues();
    const headers = values[0].map(h => String(h).trim());
    const entries = [];

    for (let i = 1; i < values.length; i++) {
      const data = buildApplicationDataFromRow(headers, values[i]);
      if (!data.exhibitorName && !data.name) continue;

      entries.push({
        key: waitlistRowKey(headers, values[i]),
        submittedAt: data.submittedAt,
        name: data.name,
        email: data.email,
        exhibitorName: data.exhibitorName,
        boothName: data.boothName,
        // 繰り上げたときに案内する金額（ワークショップの希望は、時間帯が空いていれば加わる）
        totalFee: rebuildCalculationResult(data).totalFee,
        workshopWish: data.workshop && !data.workshop.reserved ? data.workshop.label : '',
        workshopFee: data.workshop ? data.workshop.fee : 0,
        lineLinked: !!data.lineUserId
      });
    }

    return { success: true, entries: entries, boothCounts: boothCounts };
  } catch (error) {
    console.error('getWaitlistEntries error:', error);
    return { success: false, error: error.message, entries: [] };
  }
}

/**
 * 選んだキャンセル待ちの方を繰り上げ、料金・振込先入りの案内を送る。
 *
 * 1人ずつ、次の順に行う。
 *   1. ワークショップの希望があれば、その時間帯が空いているときだけ押さえる（埋まっていれば希望のまま）
 *   2. 行を「キャンセル待ち」から「申込データ」へ移す（マスターDBの申込区分は「繰り上げ」にする）
 *   3. 料金・振込先入りの確認メールを送る（LINEの本文は返して、Workerが送る）
 * 行を移してからメールを送るので、メールだけ失敗しても繰り上げは済んでいる
 * （その場合は「メール再送」タブから再送できる）。
 *
 * テスト送信先を指定したときは、行は動かさず、繰り上げた場合のメールをそのアドレスへ1通だけ送る。
 *
 * @param {Object} params { accessToken, spreadsheetId, databaseSpreadsheetId, keys: string[], testEmail }
 */
function promoteWaitlistEntries(params) {
  try {
    verifyAdminAccessToken(params.accessToken);

    const seen = {};
    let keys = (Array.isArray(params.keys) ? params.keys : [])
      .map(k => String(k || ''))
      .filter(k => {
        if (!k.trim() || seen[k]) return false;
        seen[k] = true;
        return true;
      });

    if (keys.length === 0) {
      return { success: false, error: '繰り上げる方が選択されていません', results: [] };
    }
    if (keys.length > PROMOTE_MAX_PER_REQUEST) {
      return {
        success: false,
        error: `一度に繰り上げられるのは${PROMOTE_MAX_PER_REQUEST}件までです（${keys.length}件が指定されました）`,
        results: []
      };
    }

    const override = normalizeEmailAddress(params.testEmail);
    if (override && !isValidEmail(override)) {
      return { success: false, error: `テスト送信先のメールアドレスが正しくありません: ${override}`, results: [] };
    }
    const isTest = !!override;
    // テスト送信は、文面の確認用に1通だけ送る
    if (isTest) keys = keys.slice(0, 1);

    // 送信途中で日次上限に当たると「繰り上げたのに案内が届かない」人が出るため、先に残数を確認する
    let remainingQuota = null;
    try {
      remainingQuota = MailApp.getRemainingDailyQuota();
    } catch (quotaError) {
      console.warn('Failed to read mail quota: ' + quotaError.message);
    }
    if (remainingQuota !== null && remainingQuota < keys.length) {
      return {
        success: false,
        error: `本日の送信可能数が足りません（残り${remainingQuota}件 / 繰り上げ${keys.length}件）。時間をおいて再度お試しください。`,
        results: []
      };
    }

    const spreadsheetId = params.spreadsheetId || CONFIG.SPREADSHEET_ID;
    const ss = SpreadsheetApp.openById(spreadsheetId);
    const waitSheet = ss.getSheetByName(CONFIG.WAITLIST_SHEET_NAME);
    if (!waitSheet) {
      return { success: false, error: '「キャンセル待ち」シートが見つかりません', results: [] };
    }

    const results = [];
    keys.forEach(key => {
      let exhibitorName = '';
      let moved = false;
      let movedLineUserId = '';
      let movedLineDisplayName = '';
      let movedSubmittedAt = '';
      try {
        // 行を消すたびに位置がずれるので、1人ごとに読み直して探す
        const display = waitSheet.getDataRange().getDisplayValues();
        const headers = (display[0] || []).map(h => String(h).trim());
        let rowIndex = -1;
        for (let i = 1; i < display.length; i++) {
          if (waitlistRowKey(headers, display[i]) === key) {
            rowIndex = i;
            break;
          }
        }
        if (rowIndex < 0) {
          throw new Error('キャンセル待ちシートに見つかりません（繰り上げ済みか、行が変更・削除されています。一覧を読み込み直してください）');
        }

        const data = buildApplicationDataFromRow(headers, display[rowIndex]);
        exhibitorName = data.exhibitorName || data.name || `${rowIndex + 1}行目`;

        if (!data.email) {
          throw new Error('メールアドレスが登録されていません');
        }
        if (!isTest && !isValidEmail(data.email)) {
          throw new Error(`メールアドレスの形式が正しくありません: ${data.email}`);
        }
        if (!data.boothId) {
          throw new Error(`出展ブース「${data.boothName || '（空欄）'}」がブース定義（CONFIG.BOOTHS）と一致しません`);
        }

        // ワークショップの希望は、時間帯が空いているときだけ押さえる（空いていなければ希望のまま案内する）
        let workshopNote = '';
        if (data.workshop && !data.workshop.reserved) {
          if (data.workshop.slot && !isWorkshopSlotTaken(spreadsheetId, data.workshop.slot)) {
            data.workshop.reserved = true;
            workshopNote = `ワークショップ ${data.workshop.label} を確保`;
          } else {
            workshopNote = `ワークショップ ${data.workshop.label} は埋まっているため希望のまま（料金に含めていません）`;
          }
        }

        data.waitlist = false;
        data.promoted = true;
        const calculationResult = rebuildCalculationResult(data);

        if (!isTest) {
          moveWaitlistRow(ss, waitSheet, headers, rowIndex, data);
          moved = true;
          movedLineUserId = data.lineUserId;
          movedLineDisplayName = data.lineDisplayName;
          movedSubmittedAt = data.submittedAt;
          markMasterRowPromoted(params.databaseSpreadsheetId, spreadsheetId, data);
        }

        const recipient = override || data.email;
        try {
          sendConfirmationEmail(data, calculationResult, recipient);
        } catch (mailError) {
          throw new Error(isTest
            ? `メールを送れませんでした: ${mailError.message}`
            : `繰り上げは完了しましたが、メールを送れませんでした（「メール再送」タブから再送できます）: ${mailError.message}`);
        }

        // LINEで送る本文（送信はWorkerが行う）。組み立てに失敗してもメールは届いている
        let lineMessage = '';
        if (!isTest && data.lineUserId) {
          try {
            lineMessage = buildLineConfirmationText(data, calculationResult);
          } catch (lineError) {
            console.error('Failed to build LINE promotion text:', lineError);
          }
        }

        results.push({
          key: key,
          exhibitorName: exhibitorName,
          registeredEmail: data.email,
          sentTo: recipient,
          isTest: isTest,
          totalFee: calculationResult.totalFee,
          workshopNote: workshopNote,
          // LINEの送り先・LINE管理アプリのタグの付け替えに使う（Workerはブラウザへ返さない）
          lineUserId: isTest ? '' : data.lineUserId,
          lineDisplayName: isTest ? '' : data.lineDisplayName,
          submittedAt: data.submittedAt,
          lineMessage: lineMessage,
          moved: moved,
          success: true
        });
      } catch (rowError) {
        console.error(`Promote failed for ${key}:`, rowError);
        // 行を移したあとにメールだけ失敗した方も、LINE管理アプリのタグは付け替える（Workerが行う）
        results.push({
          key: key,
          exhibitorName: exhibitorName,
          moved: moved,
          lineUserId: moved ? movedLineUserId : '',
          lineDisplayName: moved ? movedLineDisplayName : '',
          submittedAt: moved ? movedSubmittedAt : '',
          success: false,
          error: rowError.message
        });
      }
    });

    return {
      success: true,
      total: results.length,
      succeeded: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      results: results
    };
  } catch (error) {
    console.error('promoteWaitlistEntries error:', error);
    return { success: false, error: error.message, results: [] };
  }
}

/**
 * LINE管理アプリ（line-manager）へ送り直す申込者。LINEユーザーIDのある行だけ。
 *
 * 申込時の連携が失敗していた方に、あとから出展名・開催回タグを付けるために使う。
 * 「申込データ」の方は出展者、「キャンセル待ち」の方はキャンセル待ちとして返す。
 * 同じLINEの方が両方にいれば、出展者を優先する（キャンセル待ちタグは外す側になる）。
 */
function getLineManagerTargets(params) {
  try {
    verifyAdminAccessToken(params.accessToken);

    const ss = SpreadsheetApp.openById(params.spreadsheetId || CONFIG.SPREADSHEET_ID);
    const byUser = {};
    const order = [];
    [[CONFIG.SHEET_NAME, false], [CONFIG.WAITLIST_SHEET_NAME, true]].forEach(([sheetName, waitlist]) => {
      const sheet = ss.getSheetByName(sheetName);
      if (!sheet || sheet.getLastRow() <= 1) return;

      const values = sheet.getDataRange().getDisplayValues();
      const headers = values[0].map(h => String(h).trim());
      for (let i = 1; i < values.length; i++) {
        const data = buildApplicationDataFromRow(headers, values[i]);
        if (!data.lineUserId || byUser[data.lineUserId]) continue;
        byUser[data.lineUserId] = true;
        order.push({
          lineUserId: data.lineUserId,
          lineDisplayName: data.lineDisplayName,
          exhibitorName: data.exhibitorName,
          submittedAt: data.submittedAt,
          waitlist: waitlist
        });
      }
    });

    return { success: true, targets: order };
  } catch (error) {
    console.error('getLineManagerTargets error:', error);
    return { success: false, error: error.message, targets: [] };
  }
}

/**
 * キャンセル待ちの1行を「申込データ」の末尾へ移す（列は見出し名で合わせる）。
 * 値は表示文字列ではなくセルの値のまま写す（金額・日時の型を変えないため）。
 * ワークショップの時間帯を押さえたときは、「希望：…」を時間帯の表記に書き換える。
 */
function moveWaitlistRow(ss, waitSheet, waitHeaders, rowIndex, data) {
  let mainSheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!mainSheet) {
    mainSheet = ss.insertSheet(CONFIG.SHEET_NAME, 0);
  }
  if (mainSheet.getLastRow() === 0) {
    addEventHeaderRow(mainSheet);
  }
  ensureImageStatusHeader(mainSheet);
  ensureSlideNameHeader(mainSheet);
  ensureWorkshopHeaders(mainSheet, 'スライド用出展名');
  ensureTextColumnFormat(mainSheet);

  const lastCol = Math.max(mainSheet.getLastColumn(), 1);
  const mainHeaders = mainSheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  const raw = waitSheet.getRange(rowIndex + 1, 1, 1, Math.max(waitSheet.getLastColumn(), 1)).getValues()[0];

  const row = mainHeaders.map(header => {
    if (header === WORKSHOP_SLOT_HEADER && data.workshop) return formatWorkshopSlotCell(data);
    const idx = header ? waitHeaders.indexOf(header) : -1;
    return idx > -1 && idx < raw.length ? raw[idx] : '';
  });

  appendApplicationRow(mainSheet, row);
  waitSheet.deleteRow(rowIndex + 1);
  // 次の人の空き確認（ワークショップ）・定員の数え直しで、この行が見えているように
  SpreadsheetApp.flush();
}

/**
 * マスターDBの同じ申込の「申込区分」を「キャンセル待ち」から「繰り上げ」に変える。
 * 次回の申込で前回の内容を呼び出すときや、再送でも振込先入りの案内になるように。
 * 見つからなくても繰り上げ自体は止めない（ログのみ）。
 */
function markMasterRowPromoted(databaseSpreadsheetId, eventSpreadsheetId, data) {
  try {
    if (!databaseSpreadsheetId || databaseSpreadsheetId === eventSpreadsheetId) return;

    const sheet = SpreadsheetApp.openById(databaseSpreadsheetId).getSheetByName(CONFIG.SHEET_NAME);
    if (!sheet || sheet.getLastRow() <= 1) return;

    const values = sheet.getDataRange().getDisplayValues();
    const headers = values[0].map(h => String(h).trim());
    const col = (name) => headers.indexOf(name);
    const typeIdx = col('申込区分');
    if (typeIdx < 0) return;

    // 新しい行ほど下にあるので、下から探す
    for (let i = values.length - 1; i >= 1; i--) {
      const row = values[i];
      if (String(row[typeIdx]).trim() !== WAITLIST_LABEL) continue;
      if (String(row[col('申込日時')] || '').trim() !== data.submittedAt) continue;
      if (String(row[col('メールアドレス')] || '').trim() !== data.email) continue;

      sheet.getRange(i + 1, typeIdx + 1).setValue(PROMOTED_LABEL);
      const slotIdx = col(WORKSHOP_SLOT_HEADER);
      if (slotIdx > -1 && data.workshop) {
        sheet.getRange(i + 1, slotIdx + 1).setValue(formatWorkshopSlotCell(data));
      }
      return;
    }
    console.warn(`markMasterRowPromoted: マスターDBに該当行が見つかりません (${data.email})`);
  } catch (e) {
    console.warn('markMasterRowPromoted failed: ' + e.message);
  }
}

/**
 * シート1行分の値を、申込フォームから届く data と同じ形に戻す。
 *
 * 列の並びはイベント用（座席番号あり）とマスターDB用（開催回あり）で異なるので、
 * 位置ではなく見出し名で引く。
 */
function buildApplicationDataFromRow(headers, row) {
  const cell = (name) => {
    const idx = headers.indexOf(name);
    if (idx < 0 || idx >= row.length) return '';
    const val = row[idx];
    return val !== undefined && val !== null ? String(val).trim() : '';
  };

  // 「あり」「はい」といった保存済みの表示文字列を、フォームが送ってくる '1' / '0' に戻す
  const flag = (name, trueLabel) => cell(name) === trueLabel ? '1' : '0';

  const data = {
    submittedAt: cell('申込日時'),
    name: cell('氏名'),
    furigana: cell('フリガナ'),
    email: cell('メールアドレス'),
    // 数値として保存されてしまった古い行でも、先頭0を戻して再送メールに載せる
    phoneNumber: normalizePhoneNumber(cell('電話番号')),
    postalCode: normalizePostalCode(cell('郵便番号')),
    address: cell('住所'),
    isMember: flag('協会会員', 'はい'),
    category: cell('出展カテゴリ'),
    exhibitorName: cell('出展名'),
    specialtyGenres: cell('得意ジャンル'),
    // 申込フォームは boothId を送ってくるが、シートにはブース名しか残っていない。
    // 申込時と同じ形で渡せるよう、ブース定義から逆引きする。
    boothId: findBoothIdByName(cell('出展ブース')),
    boothName: cell('出展ブース'),
    equipment: cell('ボディーブース持ち込み物品'),
    menuName: cell('出展メニュー'),
    advanceReservation: cell('事前予約') || '不可',
    selfIntro: cell('自己紹介'),
    shortPR: cell('一言PR'),
    photoPermission: cell('写真掲載可否'),
    profileImageUrl: cell('プロフィール写真'),
    // シートには "Instagram: https://..." の形で入っているので、
    // sendConfirmationEmail が期待するJSON文字列へ戻す
    snsLinks: JSON.stringify(parseSnsLinks(cell('SNS'))),
    extraStaff: toNumber(cell('参加人数追加オプション')),
    extraChairs: toNumber(cell('椅子追加')),
    usePower: flag('コンセント', 'あり'),
    stampRallyPrize: cell('景品提供') || 'ない',
    prizeContent: cell('景品内容'),
    partyAttend: cell('懇親会出欠') || '欠席',
    partyCount: toNumber(cell('懇親会人数')),
    secondaryPartyAttend: cell('二次会出欠') || '欠席',
    secondaryPartyCount: toNumber(cell('二次会人数')),
    notes: cell('備考・質問'),
    lineUserId: cell('LINEユーザーID'),
    lineDisplayName: cell('LINE表示名'),
    recordedTotalFee: toNumber(cell('合計金額')),
    // マスターDBでキャンセル待ちと記録された行は、再送でも振込先を載せない。
    // イベント用シートのキャンセル待ちは別シートなので、「申込データ」へ移した行は通常の案内になる
    waitlist: cell('申込区分') === WAITLIST_LABEL
  };

  // ワークショップ。料金列の額は、時間帯を押さえていても希望でも合計金額に含まれている（ブース料の逆算で差し引く）。
  // 時間帯列が時刻で始まれば押さえた枠として料金に含め、「希望：…」や空欄なら含めない。
  // 繰り上げで割り当てるときは、事務局が時間帯列だけ書き換えればよい（合計金額は直さなくてよい）
  data.workshopRecordedFee = toNumber(cell(WORKSHOP_FEE_HEADER));
  data.workshop = readWorkshopFromRow(cell(WORKSHOP_SLOT_HEADER), data.workshopRecordedFee);

  // 早割の適用有無も保存されていないため、逆算したブース料が早割価格と一致するかで判定する
  data.isEarlyBird = inferEarlyBird(data) ? '1' : '0';

  return data;
}

/**
 * シートのワークショップ2列を、申込時と同じ data.workshop の形に戻す。申し込んでいなければ null。
 * 時刻で始まれば押さえた枠（reserved）、「希望：…」なら希望のまま（キャンセル待ちから繰り上げて、まだ割り当てていない）。
 */
function readWorkshopFromRow(slotCell, fee) {
  const text = String(slotCell || '').trim();
  const slot = workshopSlotKey(text);
  if (slot) return { slot: slot, label: text, fee: fee, reserved: true };

  if (text.indexOf(WORKSHOP_WISH_PREFIX) === 0) {
    const label = text.slice(WORKSHOP_WISH_PREFIX.length).trim();
    return { slot: workshopSlotKey(label), label: label, fee: fee, reserved: false };
  }
  return null;
}

/**
 * 再送用に料金内訳を組み立て直す。
 */
function rebuildCalculationResult(data) {
  const options = buildOptionFees(data);
  const boothFee = deriveBoothFee(data);

  return {
    totalFee: boothFee + options.total,
    breakdown: {
      booth: boothFee,
      staff: options.staff,
      chairs: options.chairs,
      power: options.power,
      party: options.party,
      workshop: options.workshop,
      memberDiscount: options.memberDiscount
    }
  };
}

// シートに残っている項目だけでオプション料金を積み直す（ワークショップは時間帯を押さえた行だけ）
function buildOptionFees(data) {
  const staff = (parseInt(data.extraStaff || 0, 10) || 0) * CONFIG.UNIT_PRICES.staff;
  const chairs = (parseInt(data.extraChairs || 0, 10) || 0) * CONFIG.UNIT_PRICES.chair;
  const power = data.usePower === '1' ? CONFIG.UNIT_PRICES.power : 0;
  const party = (parseInt(data.partyCount || 0, 10) || 0) * CONFIG.UNIT_PRICES.party;
  const workshop = data.workshop && data.workshop.reserved ? data.workshop.fee : 0;
  const memberDiscount = data.isMember === '1' ? -CONFIG.MEMBER_DISCOUNT : 0;

  return {
    staff: staff,
    chairs: chairs,
    power: power,
    party: party,
    workshop: workshop,
    memberDiscount: memberDiscount,
    total: staff + chairs + power + party + workshop + memberDiscount
  };
}

/**
 * ブース料を求める。
 *
 * 早割の適用有無は保存されていないため、確定額であるシートの合計金額を正とし、
 * 「合計 − オプション計」で逆算する。こうすると申込時に案内した金額と必ず一致する。
 * 合計金額が空の行（手入力の行など）だけ、ブース定義の通常価格にフォールバックする。
 * ワークショップ料金列の額は、時間帯を押さえたかに関係なく合計金額に入っているので、いつも差し引く。
 */
function deriveBoothFee(data) {
  const recordedTotalFee = parseInt(data.recordedTotalFee || 0, 10) || 0;
  if (recordedTotalFee > 0) {
    const options = buildOptionFees(data);
    return recordedTotalFee - (options.total - options.workshop) - (data.workshopRecordedFee || 0);
  }

  const booth = CONFIG.BOOTHS[data.boothId];
  return booth ? booth.regular : 0;
}

/**
 * 早割が適用されていたかを、逆算したブース料から判定する。
 *
 * 会員は早割適用外（calculatePrice と同じ扱い）。早割価格と通常価格が同額のブースは
 * どちらでも結果が変わらないため false を返す。
 */
function inferEarlyBird(data) {
  const booth = CONFIG.BOOTHS[data.boothId];
  if (!booth) return false;
  if (data.isMember === '1') return false;
  if (booth.earlyBird === booth.regular) return false;

  return deriveBoothFee(data) === booth.earlyBird;
}

// ブース名（シートに保存されている表示名）からブースIDを逆引きする。見つからなければ空文字。
function findBoothIdByName(boothName) {
  const target = String(boothName || '').trim();
  if (!target) return '';

  for (const key in CONFIG.BOOTHS) {
    if (CONFIG.BOOTHS[key].name === target) return key;
  }
  return '';
}

// "¥30,000" や "3,000円" のような表示文字列から数値を取り出す
function toNumber(value) {
  const num = parseInt(String(value || '').replace(/[^0-9-]/g, ''), 10);
  return Number.isFinite(num) ? num : 0;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

// ========================================
// 電話番号・郵便番号（先頭0が消えないようにする）
// ========================================

// スプレッドシートで数値に直されると困る列。appendApplicationRow で文字列として書き込む
const TEXT_COLUMN_HEADERS = ['電話番号', '郵便番号'];

/**
 * 電話番号を文字列にそろえる。
 *
 * 「09012345678」のような数字だけの値は、スプレッドシートに入ると数値として
 * 扱われて先頭の0が落ちる（9012345678）。保存済みの行を読み戻すときや、
 * 数値で届いたときに、桁数から先頭0を補って元の表記に戻す。
 */
function normalizePhoneNumber(value) {
  if (value === undefined || value === null) return '';

  const text = String(value)
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[‐‑‒–—―ー－]/g, '-') // 全角・記号のハイフンは半角にそろえる
    .replace(/[\s()（）]/g, '');

  // 市外局番・携帯の先頭0が欠けている（9012345678 / 834123456 など）
  const digits = text.replace(/-/g, '');
  if (/^[1-9][0-9]{8,9}$/.test(digits)) return '0' + text;

  return text;
}

/**
 * 郵便番号を「123-4567」の形にそろえる。
 *
 * 電話番号と同じく、「0120123」のような数字だけの値はスプレッドシートで
 * 数値として扱われて先頭の0が落ちる（120123）。6桁になっていれば0を補い、
 * 7桁そろったところでハイフンを入れて申込フォームと同じ表記に戻す。
 */
function normalizePostalCode(value) {
  if (value === undefined || value === null) return '';

  const text = String(value)
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[‐‑‒–—―ー－]/g, '-')
    .replace(/[\s〒]/g, '');

  let digits = text.replace(/-/g, '');
  if (!/^[0-9]+$/.test(digits)) return text; // 数字以外が混ざっていれば触らない

  if (digits.length === 6) digits = '0' + digits; // 先頭0が落ちている
  if (digits.length === 7) return digits.slice(0, 3) + '-' + digits.slice(3);

  return text;
}

/**
 * 行を追加する。電話番号・郵便番号の列は、Sheetsが数値に直して先頭0を落とさないよう、
 * セルを「書式なしテキスト」にしてから文字列で入れ直す。
 */
function appendApplicationRow(sheet, row) {
  sheet.appendRow(row);

  try {
    const rowIndex = sheet.getLastRow();
    const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0]
      .map(h => String(h).trim());

    TEXT_COLUMN_HEADERS.forEach(name => {
      const col = headers.indexOf(name);
      if (col < 0 || col >= row.length) return;
      const value = row[col];
      if (value === undefined || value === null || value === '') return;
      sheet.getRange(rowIndex, col + 1).setNumberFormat('@').setValue(String(value));
    });
  } catch (e) {
    // 書式の直しに失敗しても申込そのものは通す（値は行に入っている）
    console.warn('appendApplicationRow: 文字列列の書き込みに失敗 ' + e.message);
  }
}

/**
 * 電話番号・郵便番号の列を文字列として扱えるようにする。
 * - 列の表示形式を「書式なしテキスト」にする（運営が手入力しても先頭0が残る）
 * - すでに数値で入ってしまっている行は、先頭0を戻して文字列で入れ直す
 */
function ensureTextColumnFormat(sheet) {
  try {
    const lastCol = Math.max(sheet.getLastColumn(), 1);
    if (sheet.getLastRow() < 1) return;

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());

    TEXT_COLUMN_HEADERS.forEach(name => {
      const col = headers.indexOf(name);
      if (col < 0) return;

      const maxRows = sheet.getMaxRows();
      if (maxRows >= 2) {
        sheet.getRange(2, col + 1, maxRows - 1, 1).setNumberFormat('@');
      }

      const lastRow = sheet.getLastRow();
      if (lastRow < 2) return;

      const normalize = name === '郵便番号' ? normalizePostalCode : normalizePhoneNumber;
      const range = sheet.getRange(2, col + 1, lastRow - 1, 1);
      const values = range.getValues();
      let hasNumber = false;
      const restored = values.map(([value]) => {
        if (typeof value !== 'number') return [value];
        hasNumber = true;
        return [normalize(value)];
      });
      if (hasNumber) range.setValues(restored);
    });
  } catch (e) {
    console.warn('ensureTextColumnFormat failed: ' + e.message);
  }
}

// ========================================
// 過去出展者への一斉メール（管理画面用）
// ========================================

// マスターDBの列位置（1始まり）。氏名はC列、メールアドレスはE列
const MASTER_NAME_COLUMN = 3;
const MASTER_EMAIL_COLUMN = 5;

// 1回のリクエストで送れる上限。doPost のロックを長時間握らないための保険。
const CUSTOM_MAIL_MAX_PER_REQUEST = 20;

// 件名・本文のこの文字を、送信先ごとのお名前（C列）に置き換える
const CUSTOM_MAIL_NAME_TAG = '{{氏名}}';

// 一斉メールの送信履歴（マスターDBと同じスプレッドシートに作る）。
// Gmailの1日の送信上限で全員に送り切れず日をまたぐときも、同じ件名のメールを
// 同じ方へ二度送らないために使う。
const CUSTOM_MAIL_LOG_SHEET_NAME = 'メール送信履歴';
const CUSTOM_MAIL_LOG_HEADERS = ['送信日時', '件名', 'メールアドレス', 'お名前'];

// 一斉メールに使わずに残しておく1日の送信数。
// 案内を見た方がその日に申し込むと、申込者への確認メールと事務局への通知で1件2通を使う。
// 一斉メールで上限を使い切ると、その確認メールが送れず申込がエラーになるため、枠を残しておく。
const CUSTOM_MAIL_QUOTA_RESERVE = 20;

/**
 * 管理画面（Worker）からの呼び出しであることを確かめる。
 *
 * GASのWebアプリURLは公開リポジトリに載っていて誰でも呼べる。任意の件名・本文を
 * 事務局のGmailから送れる操作や、過去出展者全員の連絡先を返す操作を素通しにすると、
 * なりすましメールの踏み台や個人情報の漏えいにつながる。
 * Workerは管理画面の認証を通ったときだけ、GASデプロイ用に連携済みの
 * 所有アカウント本人のGoogleトークンを添えてくる。そのトークンでこのプロジェクトを
 * 読めるかをApps Script APIで確かめ、読めなければ断る。
 */
function verifyAdminAccessToken(accessToken) {
  if (!accessToken) {
    throw new Error('認証情報がありません。管理画面から操作してください');
  }
  try {
    scriptApi(accessToken, `projects/${ScriptApp.getScriptId()}`);
  } catch (e) {
    console.warn('verifyAdminAccessToken failed: ' + e.message);
    throw new Error('Googleアカウントの認証を確認できませんでした。管理画面のデプロイタブで連携状態を確認してください');
  }
}

// 全角の＠や前後の空白が混ざっていても送れる形にそろえる
function normalizeEmailAddress(value) {
  return String(value || '').normalize('NFKC').replace(/\s/g, '');
}

/**
 * マスターDB（全履歴）から、メールアドレスごとに1名へまとめた送信先を作る。
 *
 * 複数回出展した方は同じアドレスの行が複数あるため、アドレス（大小文字・全角半角・空白の
 * 違いは同じとみなす）で1名にまとめ、1通しか届かないようにする。
 * お名前は、空欄でない一番新しい行のものを使う。
 * 開催回・出展名・申込区分は補足表示用なので、列位置ではなく見出し名で引く。
 *
 * @return {{recipients: Array, byEmail: Object, totalRows: number, duplicateRows: number, skipped: number}}
 */
function loadMasterMailRecipients(ss) {
  const sheet = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.getSheets()[0];
  const values = sheet.getDataRange().getDisplayValues();
  const headers = (values[0] || []).map(h => String(h).trim());

  const colIndex = (names) => {
    for (const name of names) {
      const idx = headers.indexOf(name);
      if (idx > -1) return idx;
    }
    return -1;
  };
  const eventIdx = colIndex(['開催回', '元ファイル名']);
  const exhibitorIdx = colIndex(['出展名']);
  const typeIdx = colIndex(['申込区分']);
  const cell = (row, idx) => (idx < 0 || idx >= row.length) ? '' : String(row[idx] || '').trim();

  const byEmail = {};
  let totalRows = 0;
  let duplicateRows = 0;
  let skipped = 0;

  // 1行目は見出し
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const email = normalizeEmailAddress(row[MASTER_EMAIL_COLUMN - 1]);
    const name = cell(row, MASTER_NAME_COLUMN - 1);

    if (!email && !name) continue; // 空行
    if (!isValidEmail(email)) {
      skipped++;
      continue;
    }

    totalRows++;
    const key = email.toLowerCase();
    let recipient = byEmail[key];
    if (recipient) {
      duplicateRows++;
    } else {
      recipient = byEmail[key] = { email: email, name: '', exhibitorName: '', events: [], rowCount: 0, lastRow: 0 };
    }

    // 行は申込順に並んでいるので、後の行ほど新しい
    recipient.email = email;
    recipient.rowCount++;
    recipient.lastRow = i;
    if (name) recipient.name = name;
    const exhibitorName = cell(row, exhibitorIdx);
    if (exhibitorName) recipient.exhibitorName = exhibitorName;

    let eventLabel = cell(row, eventIdx);
    if (eventLabel && cell(row, typeIdx) === WAITLIST_LABEL) eventLabel += `（${WAITLIST_LABEL}）`;
    if (eventLabel && recipient.events.indexOf(eventLabel) < 0) recipient.events.push(eventLabel);
  }

  // 直近に申し込んだ方を上に出す
  const recipients = Object.keys(byEmail)
    .map(key => byEmail[key])
    .sort((a, b) => b.lastRow - a.lastRow);

  return {
    recipients: recipients,
    byEmail: byEmail,
    totalRows: totalRows,
    duplicateRows: duplicateRows,
    skipped: skipped
  };
}

/**
 * 一斉メールの送信履歴を、アドレスごとの [{subject, sentAt}] にして返す（アドレスは小文字）。
 */
function loadCustomMailLog(ss) {
  const sheet = ss.getSheetByName(CUSTOM_MAIL_LOG_SHEET_NAME);
  if (!sheet) return {};

  const values = sheet.getDataRange().getDisplayValues();
  const log = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const subject = String(row[1] || '').trim();
    const key = normalizeEmailAddress(row[2]).toLowerCase();
    if (!subject || !key) continue;
    (log[key] = log[key] || []).push({ subject: subject, sentAt: String(row[0] || '') });
  }
  return log;
}

function getOrCreateCustomMailLogSheet(ss) {
  let sheet = ss.getSheetByName(CUSTOM_MAIL_LOG_SHEET_NAME);
  if (!sheet) {
    // 末尾に足す（先頭に入ると、開いたときに「申込データ」ではなくこちらが出てしまう）
    sheet = ss.insertSheet(CUSTOM_MAIL_LOG_SHEET_NAME, ss.getSheets().length);
    sheet.appendRow(CUSTOM_MAIL_LOG_HEADERS);
  }
  return sheet;
}

// 本日あと何通送れるか。取得できなければ null
function getRemainingMailQuota() {
  try {
    return MailApp.getRemainingDailyQuota();
  } catch (e) {
    console.warn('Failed to read mail quota: ' + e.message);
    return null;
  }
}

/**
 * 本日、申込の確認メール用に残しておく通数。
 *
 * applicationStart は管理画面「申込受付期間」の開始日時（日本時間の "2026-10-01 10:00:00" 形式）で、
 * Workerが最新の設定（config.json）から付けてくる。
 * 受付開始日より前の日は申込が来ないので0にして、全部を一斉メールに使えるようにする。
 * 受付開始日の当日は、開始時刻の前でも枠を残す（その日の送信数を使い切ると、開始後に届いた申込の確認メールが送れないため）。
 * 開始日時が未設定・読めないときは、常に枠を残す（安全側）。
 */
function getCustomMailQuotaReserve(applicationStart) {
  const startDate = applicationStartDate(applicationStart);
  if (!startDate) return CUSTOM_MAIL_QUOTA_RESERVE;
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  return today < startDate ? 0 : CUSTOM_MAIL_QUOTA_RESERVE;
}

// "2026-10-01 10:00:00" → "2026-10-01"（設定の値は日本時間なので、日付部分がそのまま日本時間の日付）。読めなければ ''
function applicationStartDate(text) {
  const m = String(text || '').trim().match(/^(\d{4}-\d{2}-\d{2})[ T]\d{2}:\d{2}/);
  return m ? m[1] : '';
}

// 本日、一斉メールに使える通数（申込の確認メール用の枠 reserve を除く）。取得できなければ null
function getAvailableCustomMailQuota(remainingQuota, reserve) {
  return remainingQuota === null ? null : Math.max(0, remainingQuota - reserve);
}

/**
 * 一斉メールの送信先一覧を返す。
 *
 * 各送信先には、これまでに一斉メールで送った件名（sent）を添える。
 * 管理画面は入力中の件名と照らして、送信済みの方を選べないようにする。
 */
function getMailRecipients(accessToken, spreadsheetId, applicationStart) {
  try {
    verifyAdminAccessToken(accessToken);

    const ss = SpreadsheetApp.openById(spreadsheetId || CONFIG.SPREADSHEET_ID);
    const loaded = loadMasterMailRecipients(ss);
    const log = loadCustomMailLog(ss);
    const remainingQuota = getRemainingMailQuota();
    const reserve = getCustomMailQuotaReserve(applicationStart);

    return {
      success: true,
      recipients: loaded.recipients.map(r => ({
        email: r.email,
        name: r.name,
        exhibitorName: r.exhibitorName,
        events: r.events,
        rowCount: r.rowCount,
        sent: log[r.email.toLowerCase()] || []
      })),
      totalRows: loaded.totalRows,
      duplicateRows: loaded.duplicateRows,
      skipped: loaded.skipped,
      remainingQuota: remainingQuota,
      availableQuota: getAvailableCustomMailQuota(remainingQuota, reserve),
      quotaReserve: reserve
    };
  } catch (error) {
    console.error('getMailRecipients error:', error);
    return { success: false, error: error.message, recipients: [] };
  }
}

/**
 * 選ばれた過去出展者へ、任意の件名・本文のメールを送る。
 *
 * - 送信先はマスターDBにあるアドレスに限る（任意のアドレスへは送らない）
 * - 同じアドレスは1通だけ。同じ件名のメールを送信済みの方には送らない（送信履歴で判定）
 * - 件名・本文の {{氏名}} は、送信先ごとにC列のお名前へ置き換える
 * - testEmail を指定したときは、先頭の方のお名前で差し込んだ1通だけをそのアドレスへ送る
 *   （出展者には届かないので、送信履歴には残さない）
 *
 * - 申込の確認メール用の枠は、applicationStart（受付開始日時）を見て残す（getCustomMailQuotaReserve）
 *
 * @param {{accessToken: string, spreadsheetId: string, emails: Array<string>,
 *          subject: string, body: string, testEmail: string, applicationStart: string}} params
 */
function sendCustomEmails(params) {
  try {
    verifyAdminAccessToken(params.accessToken);

    const subject = String(params.subject || '').trim();
    const body = String(params.body || '').replace(/\r\n?/g, '\n');
    if (!subject) {
      return { success: false, error: '件名を入力してください', results: [] };
    }
    if (!body.trim()) {
      return { success: false, error: '本文を入力してください', results: [] };
    }

    const seen = {};
    let targets = (Array.isArray(params.emails) ? params.emails : [])
      .map(normalizeEmailAddress)
      .filter(email => {
        const key = email.toLowerCase();
        if (!email || seen[key]) return false;
        seen[key] = true;
        return true;
      });

    if (targets.length === 0) {
      return { success: false, error: '送信先が選択されていません', results: [] };
    }
    if (targets.length > CUSTOM_MAIL_MAX_PER_REQUEST) {
      return {
        success: false,
        error: `一度に送れるのは${CUSTOM_MAIL_MAX_PER_REQUEST}件までです（${targets.length}件が指定されました）`,
        results: []
      };
    }

    const override = normalizeEmailAddress(params.testEmail);
    if (override && !isValidEmail(override)) {
      return { success: false, error: `テスト送信先のメールアドレスが正しくありません: ${override}`, results: [] };
    }
    const isTest = !!override;
    // テスト送信は、差し込みの確認用に1通だけ送る
    if (isTest) targets = targets.slice(0, 1);

    const ss = SpreadsheetApp.openById(params.spreadsheetId || CONFIG.SPREADSHEET_ID);
    const byEmail = loadMasterMailRecipients(ss).byEmail;
    const log = isTest ? {} : loadCustomMailLog(ss);
    const results = [];

    // 送信済みの方は、送る前に振り分けておく（残りの送信数の確認に含めないため）
    const toSend = [];
    targets.forEach(email => {
      const key = email.toLowerCase();
      const recipient = byEmail[key];
      const already = (log[key] || []).filter(entry => entry.subject === subject)[0];
      if (recipient && already) {
        results.push({
          email: recipient.email,
          name: recipient.name,
          success: false,
          skipped: true,
          sentAt: already.sentAt,
          error: `この件名のメールは送信済みです（${already.sentAt}）`
        });
      } else {
        toSend.push(email);
      }
    });

    // 送信途中で日次上限に当たると「一部だけ届いた」状態になるため、先に残数を確認する。
    // 本送信では、申込の確認メール用の枠には手を付けない
    const remainingQuota = getRemainingMailQuota();
    const reserve = getCustomMailQuotaReserve(params.applicationStart);
    const usableQuota = isTest ? remainingQuota : getAvailableCustomMailQuota(remainingQuota, reserve);
    if (usableQuota !== null && usableQuota < toSend.length) {
      return {
        success: false,
        error: isTest
          ? `本日の送信可能数が足りません（残り${remainingQuota}通）。明日以降にお試しください。`
          : `本日、一斉メールに使える送信数が足りません（残り${usableQuota}通 / 送信${toSend.length}通`
            + (reserve ? `。申込の確認メール用に${reserve}通を残しています` : '')
            + '）。明日以降に同じ件名で続きを送ってください。',
        results: []
      };
    }

    const logSheet = isTest || toSend.length === 0 ? null : getOrCreateCustomMailLogSheet(ss);

    toSend.forEach(email => {
      const recipient = byEmail[email.toLowerCase()];
      try {
        if (!recipient) {
          throw new Error('マスターデータベースに見つかりません（一覧を読み込み直してください）');
        }

        const personalize = (text) => text.split(CUSTOM_MAIL_NAME_TAG).join(recipient.name);
        const sentTo = override || recipient.email;

        GmailApp.sendEmail(sentTo, personalize(subject), personalize(body), {
          name: 'ぶち癒やしフェスタin東京事務局',
          replyTo: CONFIG.REPLY_TO_EMAIL
        });

        const result = {
          email: recipient.email,
          name: recipient.name,
          sentTo: sentTo,
          isTest: isTest,
          success: true
        };

        // 1通ごとに記録する。途中で止まっても、送った分は次回の送信から外れる
        if (logSheet) {
          const sentAt = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm');
          try {
            logSheet.appendRow([sentAt, subject, recipient.email, recipient.name]);
            result.sentAt = sentAt;
          } catch (logError) {
            // メールは届いているので失敗扱いにはしない。記録漏れだけ伝える
            console.error(`Failed to log custom email for ${recipient.email}:`, logError);
            result.logError = '送信履歴に記録できませんでした（同じ件名で再度送ると、この方にも届きます）';
          }
        }

        results.push(result);
      } catch (rowError) {
        console.error(`Custom email failed for ${email}:`, rowError);
        results.push({
          email: email,
          name: recipient ? recipient.name : '',
          success: false,
          error: rowError.message
        });
      }
    });

    const remainingAfter = getRemainingMailQuota();
    return {
      success: true,
      total: results.length,
      succeeded: results.filter(r => r.success).length,
      skipped: results.filter(r => r.skipped).length,
      failed: results.filter(r => !r.success && !r.skipped).length,
      results: results,
      remainingQuota: remainingAfter,
      availableQuota: getAvailableCustomMailQuota(remainingAfter, reserve)
    };

  } catch (error) {
    console.error('sendCustomEmails error:', error);
    return { success: false, error: error.message, results: [] };
  }
}

// ========================================
// ユーティリティ
// ========================================
function formatSnsLinks(snsJson) {
  try {
    const links = JSON.parse(snsJson);
    if (!Array.isArray(links) || links.length === 0) return 'なし';
    return links.map(l => `${l.type}: ${l.url}`).join('\n');
  } catch (e) {
    return '（形式エラー）';
  }
}

// ========================================
// テスト用関数
// ========================================
function testDoPost() {
  const testData = {
    postData: {
      contents: JSON.stringify({
        name: 'テスト太郎',
        furigana: 'てすとたろう',
        address: '東京都渋谷区1-2-3',
        email: 'test@example.com',
        exhibitorName: 'テストサロン',
        category: '占い・スピリチュアル',
        boothId: 'wall_1',
        boothName: '壁側1テーブル（標準2名）',
        boothPrice: 16000,
        isEarlyBird: '1',
        equipment: '',
        menuName: 'タロット占い',
        selfIntro: 'はじめまして',
        shortPR: '心を癒します',
        photoPermission: '可',
        snsLinks: JSON.stringify([
          { type: 'Instagram', url: 'https://instagram.com/test' },
          { type: 'YouTube', url: 'https://youtube.com/@test' }
        ]),
        extraStaff: '1',
        extraChairs: '0',
        usePower: '1',
        stampRallyPrize: 'ある',
        prizeContent: 'オリジナルお守り',
        isMember: '1',
        partyAttend: '出席',
        partyCount: '2',
        secondaryPartyAttend: '出席',
        secondaryPartyCount: '1',
        agreeTerms: 'on',
        notes: 'テスト備考',
        submittedAt: new Date().toISOString()
      })
    }
  };
  
  const result = doPost(testData);
  console.log(result.getContent());
}

// ========================================
// スライドテンプレート新規作成
// ========================================

/**
 * 指定されたタイプのスライドテンプレートを新規作成
 * @param {string} templateType - 'earlySns', 'lateSns', 'venue'
 * @returns {Object} 作成結果
 */
function createSlideTemplatePresentation(templateType) {
  try {
    const typeConfig = {
      'earlySns': {
        name: 'SNS用テンプレート（早期）',
        placeholders: ['{{プロフィール画像}}', '{{出展名}}', '{{メニュー}}']
      },
      'lateSns': {
        name: 'SNS用テンプレート（後期）',
        placeholders: ['{{プロフィール画像}}', '{{出展名}}', '{{メニュー}}', '{{座席番号}}']
      },
      'venue': {
        name: '会場掲示用テンプレート',
        placeholders: ['{{プロフィール画像}}', '{{出展名}}', '{{メニュー}}', '{{座席番号}}', '{{一言PR}}']
      }
    };
    
    const config = typeConfig[templateType];
    if (!config) {
      throw new Error('無効なテンプレートタイプです: ' + templateType);
    }
    
    // 新しいプレゼンテーション作成
    const presentation = SlidesApp.create(config.name);
    const presentationId = presentation.getId();
    
    // 最初のスライドを取得（空白スライド）
    let slide = presentation.getSlides()[0];
    if (!slide) {
      slide = presentation.appendSlide(SlidesApp.PredefinedLayout.BLANK);
    }
    
    // プレースホルダーテキストボックスを配置
    const slideWidth = presentation.getPageWidth();
    const slideHeight = presentation.getPageHeight();
    
    // プロフィール画像プレースホルダー（左上）
    const imageBox = slide.insertTextBox('{{プロフィール画像}}', 30, 30, 200, 200);
    imageBox.getText().getTextStyle().setFontSize(14).setBold(true);
    imageBox.setContentAlignment(SlidesApp.ContentAlignment.MIDDLE);
    
    // テキストプレースホルダーを縦に配置
    let yPos = 30;
    for (const placeholder of config.placeholders) {
      if (placeholder === '{{プロフィール画像}}') continue; // 画像は別処理
      
      const textBox = slide.insertTextBox(placeholder, 260, yPos, 400, 50);
      textBox.getText().getTextStyle().setFontSize(18);
      yPos += 60;
    }
    
    // 説明コメントを追加
    const commentBox = slide.insertTextBox(
      '【編集方法】\n' +
      '1. 背景画像やデザインを自由に設定\n' +
      '2. プレースホルダー（{{...}}）の位置やスタイルを調整\n' +
      '3. {{プロフィール画像}}は実際の画像に置換されます',
      30, slideHeight - 150, slideWidth - 60, 120
    );
    commentBox.getText().getTextStyle().setFontSize(11).setForegroundColor('#888888');
    
    presentation.saveAndClose();
    
    // プレゼンテーションの共有設定（編集者として自分のみ、閲覧はリンク共有）
    const file = DriveApp.getFileById(presentationId);
    // デフォルトで自分のみ編集可能
    
    return {
      success: true,
      presentationId: presentationId,
      presentationUrl: `https://docs.google.com/presentation/d/${presentationId}/edit`,
      message: `${config.name}を作成しました`
    };
    
  } catch (error) {
    console.error('createSlideTemplatePresentation error:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * テンプレートの1枚目のスライドの背景画像を取り出す（申込フォームのプレビュー用）。
 *
 * 背景は「背景を変更」で設定した画像（スライド→レイアウト→マスターの順に探す）を優先し、
 * 無ければスライド全体を覆う画像を背景とみなす。どちらも無ければ success:false。
 */
function getSlideBackgroundImage(presentationId) {
  try {
    const presentation = SlidesApp.openById(presentationId);
    const slide = presentation.getSlides()[0];
    if (!slide) return { success: false, error: 'スライドがありません' };

    let blob = null;
    const layout = slide.getLayout();
    const pages = [slide, layout, layout ? layout.getMaster() : null];
    for (const page of pages) {
      if (!page) continue;
      const background = page.getBackground();
      if (background && background.getType() === SlidesApp.PageBackgroundType.PICTURE) {
        blob = background.getPictureFill().getBlob();
        break;
      }
    }

    if (!blob) {
      const pageWidth = presentation.getPageWidth();
      const pageHeight = presentation.getPageHeight();
      const cover = slide.getImages().find(img =>
        img.getWidth() >= pageWidth * 0.9 && img.getHeight() >= pageHeight * 0.9);
      if (cover) blob = cover.getBlob();
    }

    if (!blob) return { success: false, error: '背景画像が見つかりません' };

    // 大きすぎる画像はJPEGにして軽くする（申込フォームを開くたびに読み込まれるため）
    if (blob.getBytes().length > 1.5 * 1024 * 1024 && blob.getContentType() !== 'image/jpeg') {
      blob = blob.getAs('image/jpeg');
    }

    return {
      success: true,
      mimeType: blob.getContentType() || 'image/jpeg',
      base64: Utilities.base64Encode(blob.getBytes())
    };
  } catch (error) {
    console.error('getSlideBackgroundImage error:', error);
    return { success: false, error: error.message };
  }
}

// ========================================
// Google Slides 画像生成機能
// ========================================

/**
 * テンプレートスライドから出展者1人分の画像を生成
 * @param {string} templateId - テンプレートスライドのID
 * @param {Object} exhibitorData - 出展者データ
 * @param {string} imageType - 画像タイプ (earlySns, lateSns, venue)
 * @param {Object} options - オプション { keepSlide: boolean }
 * @returns {Object} 結果 { success, imageUrl, error, presentationUrl, slideId }
 */
function generateExhibitorImage(templateId, exhibitorData, imageType, options = {}) {
  return generateImagesFromTemplate(templateId, [exhibitorData], imageType, options)[0];
}

/**
 * テンプレートのコピー1つで、出展者全員分の画像をまとめて生成する。
 *
 * 時間がかかるのは「ファイルのコピー・開く・保存・書き出し」なので、人数分くり返さない。
 * コピーは1回だけにして、その中でスライドを人数分に複製して書き込み、書き出しは同時に行う。
 *
 * @returns {Object[]} exhibitors と同じ並びの結果 { success, imageUrl, error, presentationUrl, slideId }
 */
function generateImagesFromTemplate(templateId, exhibitors, imageType, options = {}) {
  let copiedFile = null;
  let results = [];

  try {
    // 1. テンプレートをコピー
    const others = exhibitors.length > 1 ? `ほか${exhibitors.length - 1}名` : '';
    const copyName = `temp_${exhibitors[0].exhibitorName}${others}_${imageType}_${Date.now()}`;
    // コピー先を指定しないと元のテンプレートと同じフォルダに作られる。テンプレートが別アカウントの
    // マイドライブにあると書き込めず「Access denied: DriveApp」になるため、実行アカウント自身のマイドライブに作る
    copiedFile = DriveApp.getFileById(templateId).makeCopy(copyName, DriveApp.getRootFolder());
    const copiedId = copiedFile.getId();

    // 2. 1枚目を人数分に複製（書き込む前に行う。直前の複製を複製するので、並びは出展者の順になる）
    const presentation = SlidesApp.openById(copiedId);
    const slides = presentation.getSlides().slice(0, 1);
    if (slides.length === 0) {
      throw new Error('テンプレートにスライドがありません');
    }
    while (slides.length < exhibitors.length) {
      slides.push(slides[slides.length - 1].duplicate());
    }

    // 3. 1人1枚ずつ書き込む。誰かの分で失敗しても、ほかの人の分は続ける
    const pages = slides.map((slide, i) => {
      const page = { slideId: slide.getObjectId(), error: '' };
      try {
        fillExhibitorSlide(slide, exhibitors[i]);
      } catch (error) {
        console.error('fillExhibitorSlide error:', error);
        page.error = error.message;
      }
      return page;
    });
    presentation.saveAndClose();

    // 4. PNG画像として書き出す
    const filled = pages.filter(page => !page.error);
    exportSlidesAsImages(copiedId, filled.map(page => page.slideId)).forEach((exported, i) => {
      filled[i].blob = exported.blob;
      filled[i].error = exported.error || '';
    });

    // 5. 画像をDriveに保存
    const folder = pages.some(page => page.blob) ? openSnsImageFolder() : null;
    results = pages.map((page, i) => {
      if (page.error) return { success: false, error: page.error };
      try {
        const imageName = `${exhibitors[i].exhibitorName}_${imageType}.png`;
        const imageFile = folder.target.createFile(page.blob.setName(imageName));
        if (!folder.isPublic) {
          imageFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        }
        const imageId = imageFile.getId();
        return {
          success: true,
          imageUrl: imageFile.getUrl(),
          imageId: imageId,
          downloadUrl: `https://lh3.googleusercontent.com/d/${imageId}`,
          // 1つのファイルに複数人のスライドが入るので、その人のスライドを直接開くURLにする
          presentationUrl: `https://docs.google.com/presentation/d/${copiedId}/edit#slide=id.${page.slideId}`,
          slideId: page.slideId
        };
      } catch (error) {
        console.error('Save image error:', error);
        return { success: false, error: error.message };
      }
    });
  } catch (error) {
    console.error('generateImagesFromTemplate error:', error);
    results = exhibitors.map(() => ({ success: false, error: error.message }));
  }

  // 6. 一時ファイルを削除（オプションで残す場合を除く。1枚もできなかったときは残しても使い道がないので消す）
  if (copiedFile && !(options.keepSlide && results.some(r => r.success))) {
    try {
      copiedFile.setTrashed(true);
    } catch (error) {
      console.warn('Failed to trash temporary slide: ' + error.message);
    }
  }

  return results;
}

/**
 * 複製したスライド1枚に、出展者1人分の文字と写真を入れる。
 * 写真を入れられなかったときは例外にする（その人の画像は作らず、理由を管理画面に出す）。
 */
function fillExhibitorSlide(slide, exhibitorData) {
  replaceTextInSlide(slide, {
    // 申込者が改行位置を指定していれば、その表記でスライドに入れる
    '{{出展名}}': exhibitorData.exhibitorNameSlide || exhibitorData.exhibitorName || '',
    '{{メニュー}}': exhibitorData.menuName || '',
    '{{一言PR}}': exhibitorData.shortPR || '',
    '{{座席番号}}': exhibitorData.seatNumber || '',
    '{{自己紹介}}': exhibitorData.selfIntro || ''
  });

  insertProfileImageInSlide(slide, exhibitorData.photoUrl);
}

/**
 * 生成した画像を保存する「SNS画像」フォルダを取得または作成する。
 *
 * フォルダが公開されていれば中のファイルも公開になるので、画像ごとの共有設定（1枚ごとに待ち時間がかかる）は省ける。
 * フォルダを公開にできなかったときは isPublic: false を返し、画像ごとに設定してもらう。
 */
function openSnsImageFolder() {
  const root = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
  const folderName = 'SNS画像';
  const find = () => {
    const folders = root.getFoldersByName(folderName);
    return folders.hasNext() ? folders.next() : null;
  };

  let target = find();
  if (!target) {
    // 画像生成は同時に動くので、初回に同じ名前のフォルダを重ねて作らないよう、作るときだけロックする
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      target = find() || root.createFolder(folderName);
    } finally {
      lock.releaseLock();
    }
  }

  ensureFolderIsLinkViewable(target);
  let isPublic = false;
  try {
    isPublic = target.getSharingAccess() === DriveApp.Access.ANYONE_WITH_LINK;
  } catch (e) {
    console.warn('Failed to read sharing of folder: ' + e.message);
  }
  return { target: target, isPublic: isPublic };
}

/**
 * スライド内のテキストプレースホルダーを置換
 */
function replaceTextInSlide(slide, placeholders) {
  const shapes = slide.getShapes();
  
  shapes.forEach(shape => {
    if (shape.getText) {
      const textRange = shape.getText();
      let text = textRange.asString();
      
      for (const [placeholder, value] of Object.entries(placeholders)) {
        if (text.includes(placeholder)) {
          textRange.replaceAllText(placeholder, value);
        }
      }
    }
  });
}

/**
 * 画像の縦横比（幅÷高さ）を返す。
 *
 * ふつうは画像データの先頭に書かれた大きさを読むだけで済む。読めないときだけ、
 * 一度スライドに置いて元の大きさを測り、すぐ消す（写真を2回送ることになり、数秒余計にかかる）。
 */
function getImageAspectRatio(slide, imageBlob) {
  const size = readImageSize(imageBlob.getBytes());
  if (size) return size.width / size.height;

  const probe = slide.insertImage(imageBlob);
  const ratio = probe.getWidth() / probe.getHeight();
  probe.remove();
  return ratio > 0 && isFinite(ratio) ? ratio : 1;
}

/**
 * PNG・JPEGのデータから、画像の大きさ { width, height } を読む。
 *
 * 分からないとき（ほかの形式・壊れている）と、JPEGに「90度回して表示する」指定（Exifの向き 5〜8）が
 * あるときは null。後者は、書かれている大きさと見た目の縦横が入れ替わるため、スライドに置いて測る。
 */
function readImageSize(bytes) {
  // GASのgetBytes()は -128〜127 で返ってくる
  const u8 = (i) => bytes[i] & 0xff;
  const u16 = (i) => (u8(i) << 8) | u8(i + 1);
  const u32 = (i) => u16(i) * 65536 + u16(i + 2);
  const sized = (width, height) => (width > 0 && height > 0 ? { width: width, height: height } : null);

  // PNG: 署名（8バイト）の次が必ずIHDRで、その先頭に幅・高さが入っている
  if (bytes.length >= 24 && u32(0) === 0x89504e47 && u32(12) === 0x49484452) {
    return sized(u32(16), u32(20));
  }

  // JPEG: 目印（FF xx）ごとの区画を順に飛ばし、大きさの入った区画（SOF）を探す
  if (bytes.length < 4 || u16(0) !== 0xffd8) return null;
  let pos = 2;
  while (pos + 9 < bytes.length && u8(pos) === 0xff) {
    const marker = u8(pos + 1);
    if (marker === 0xff) { // 埋め草
      pos++;
      continue;
    }
    if (marker === 0xda) return null; // 大きさが出てこないまま画像本体に入った

    // C4・C8・CC は大きさの区画ではない
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return sized(u16(pos + 7), u16(pos + 5));
    }
    if (marker === 0xe1 && readExifOrientation(bytes, pos + 4, pos + 2 + u16(pos + 2)) >= 5) return null;
    pos += 2 + u16(pos + 2);
  }
  return null;
}

/**
 * JPEGのAPP1区画（start〜end）から、Exifの向き（1〜8）を読む。書かれていなければ 1（そのまま）。
 */
function readExifOrientation(bytes, start, end) {
  const u8 = (i) => bytes[i] & 0xff;
  const limit = Math.min(end, bytes.length);
  const tiff = start + 6; // "Exif\0\0" の次から
  if (tiff + 8 > limit || String.fromCharCode(u8(start), u8(start + 1), u8(start + 2), u8(start + 3)) !== 'Exif') return 1;

  const little = u8(tiff) === 0x49; // "II" なら下の桁が先
  const u16 = (i) => (little ? u8(i) | (u8(i + 1) << 8) : (u8(i) << 8) | u8(i + 1));
  const u32 = (i) => (little ? u16(i) + u16(i + 2) * 65536 : u16(i) * 65536 + u16(i + 2));

  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > limit) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > limit) return 1;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

/**
 * 枠(box)の中に、縦横比 ratio（幅÷高さ）を保って収まる最大の矩形を、枠の中央に置いて返す。
 */
function fitRectKeepingRatio(box, ratio) {
  let width = box.width;
  let height = width / ratio;
  if (height > box.height) {
    height = box.height;
    width = height * ratio;
  }
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width: width,
    height: height
  };
}

/**
 * 写真の枠を探す。代替テキスト（タイトルまたは説明）に {{プロフィール画像}} と書かれた画像を優先し、
 * 無ければ {{プロフィール画像}} と書かれた図形を使う。どちらも無ければ null。
 */
function findProfilePhotoFrame(slide) {
  const tag = '{{プロフィール画像}}';

  const image = slide.getImages().find(img =>
    (img.getTitle() || '').includes(tag) || (img.getDescription() || '').includes(tag));
  if (image) return image;

  return slide.getShapes().find(shape => shape.getText && shape.getText().asString().includes(tag)) || null;
}

function isDrivePhotoUrl(photoUrl) {
  return photoUrl.includes('drive.google.com') || photoUrl.includes('lh3.googleusercontent.com');
}

/**
 * DriveのURLから写真のファイルを開く。削除された・共有が制限されているときは例外になる。
 */
function openDrivePhoto(photoUrl) {
  const fileId = extractDriveFileId(photoUrl);
  if (!fileId) throw new Error('DriveのファイルIDを読み取れません: ' + photoUrl);
  return DriveApp.getFileById(fileId);
}

/**
 * 申込で引き継いだ「前回の写真」が、いまも開けるかを確かめる。
 * Driveの一時的な不調で「開けない」と決めつけないよう、1度だけ間を空けてやり直す。
 * Drive以外のURLは確かめない（申込者が送ってきた先へ、受付の中から取りにいかないため）。
 */
function canOpenProfilePhoto(photoUrl) {
  if (!isDrivePhotoUrl(photoUrl)) return true;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) Utilities.sleep(1000);
    try {
      openDrivePhoto(photoUrl);
      return true;
    } catch (error) {
      console.warn('Failed to open profile photo: ' + error.message);
    }
  }
  return false;
}

/**
 * スライドの写真の枠を、出展者の写真に差し替える。枠の無いテンプレートなら何もしない。
 *
 * 差し替えられなかったときは例外にする。そのまま続けると、テンプレートに仮置きしてある画像が
 * 写真の位置に残ったまま「成功」になり、気づかずにSNSへ載せてしまうため。
 */
function insertProfileImageInSlide(slide, photoUrl) {
  const frame = findProfilePhotoFrame(slide);
  if (!frame) return;

  const howToFix = '申込データの「プロフィール写真」列に、開ける写真のURLを入れてから作り直してください';
  if (!photoUrl) throw new Error(`プロフィール写真が登録されていません。${howToFix}`);

  let imageBlob;
  try {
    imageBlob = isDrivePhotoUrl(photoUrl)
      ? openDrivePhoto(photoUrl).getBlob()
      : UrlFetchApp.fetch(photoUrl).getBlob();
  } catch (error) {
    console.error('Failed to load profile photo:', photoUrl, error);
    throw new Error(`プロフィール写真を開けません（削除されたか、共有が制限されています）。${howToFix}`);
  }

  try {
    // 写真は切り取らず、縦横比を保ったまま枠に収める（はみ出す側を枠に合わせ、中央に置く）。
    // 申込フォームのプレビュー（apply/script.js の fitSlidePhoto）と同じ見え方にするため。
    const box = {
      left: frame.getLeft(),
      top: frame.getTop(),
      width: frame.getWidth(),
      height: frame.getHeight()
    };
    const fitted = fitRectKeepingRatio(box, getImageAspectRatio(slide, imageBlob));

    if (frame.getPageElementType &&
        frame.getPageElementType() === SlidesApp.PageElementType.IMAGE) {
      // Image要素は中身だけ差し替え、角丸などの書式を残したまま大きさを写真の縦横比に合わせる
      frame.replace(imageBlob, false);
      frame.setLeft(fitted.left).setTop(fitted.top)
        .setWidth(fitted.width).setHeight(fitted.height);
    } else {
      // テキストボックス(図形)の場合はremove+insert
      frame.remove();
      const newImage = slide.insertImage(imageBlob, fitted.left, fitted.top, fitted.width, fitted.height);
      newImage.setTitle('{{プロフィール画像}}');
    }
  } catch (error) {
    console.error('insertProfileImageInSlide error:', photoUrl, error);
    throw new Error(`プロフィール写真をスライドに貼れません（${error.message}）。${howToFix}`);
  }
}

/**
 * DriveのURLからファイルIDを抽出
 */
function extractDriveFileId(url) {
  // /d/FILE_ID/ 形式
  let match = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  
  // id=FILE_ID 形式
  match = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  
  return null;
}

// 書き出しに失敗したときに、やり直すまで待つ時間（ミリ秒）。1回ごとに長くする
const EXPORT_RETRY_WAITS_MS = [1500, 4000, 8000];

/**
 * スライドを1枚ずつPNG画像として書き出す。全員分を同時に頼み、失敗した分だけ間を空けてやり直す
 * （同時に頼みすぎると、Googleが一時的に断ってくることがあるため）。
 *
 * @returns {Object[]} slideIds と同じ並びの { blob } または { error }
 */
function exportSlidesAsImages(presentationId, slideIds) {
  const results = slideIds.map(() => ({ error: 'スライドを画像に書き出せませんでした' }));
  const headers = { 'Authorization': 'Bearer ' + ScriptApp.getOAuthToken() };
  let pending = slideIds.map((_, i) => i);

  for (let attempt = 0; pending.length > 0 && attempt <= EXPORT_RETRY_WAITS_MS.length; attempt++) {
    if (attempt > 0) {
      // 同時に動いているほかの画像生成と、やり直しの時刻が重ならないようにずらす
      Utilities.sleep(EXPORT_RETRY_WAITS_MS[attempt - 1] + Math.floor(Math.random() * 1000));
    }

    let responses;
    try {
      responses = UrlFetchApp.fetchAll(pending.map(i => ({
        url: `https://docs.google.com/presentation/d/${presentationId}/export/png`
          + `?id=${presentationId}&pageid=${encodeURIComponent(slideIds[i])}`,
        headers: headers,
        muteHttpExceptions: true
      })));
    } catch (error) {
      pending.forEach(i => { results[i] = { error: `スライドを画像に書き出せませんでした: ${error.message}` }; });
      continue;
    }

    pending = pending.filter((slideIndex, i) => {
      const status = responses[i].getResponseCode();
      const blob = status === 200 ? responses[i].getBlob() : null;
      if (blob && String(blob.getContentType()).indexOf('image/') === 0) {
        results[slideIndex] = { blob: blob };
        return false;
      }
      results[slideIndex] = { error: `スライドを画像に書き出せませんでした (HTTP ${status})` };
      return true;
    });
  }

  return rejectRepeatedImages(results);
}

/**
 * まとめて書き出した画像に、まったく同じものが混じっていたら、2枚目以降をエラーにする。
 *
 * スライドの指定（pageid）が効かないと、全員分が1枚目の人の画像になる。気づかないまま
 * 別の人の名前で保存すると、そのままSNSに載ってしまうため。
 * エラーにした分は、管理画面が1人ずつ作り直す（1人ずつなら取り違えは起きない）。
 */
function rejectRepeatedImages(results) {
  if (results.length < 2) return results;

  const seen = {};
  return results.map(result => {
    if (!result.blob) return result;
    const digest = Utilities.base64Encode(
      Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, result.blob.getBytes()));
    if (seen[digest]) return { error: 'ほかの出展者と同じ画像が書き出されました' };
    seen[digest] = true;
    return result;
  });
}

/**
 * 複数の出展者の画像を一括生成
 */
function generateBatchImages(templateId, exhibitorIds, imageType, spreadsheetId, options = {}) {
  // 出展者一覧を取得
  const listResult = getExhibitorList(spreadsheetId);
  if (!listResult.success) {
    return { success: false, error: listResult.error, results: [] };
  }
  
  const exhibitors = listResult.exhibitors.filter(e => 
    exhibitorIds.includes(e.id) || exhibitorIds.length === 0 // 空配列の場合は全員
  );
  
  const generated = exhibitors.length > 0
    ? generateImagesFromTemplate(templateId, exhibitors, imageType, options)
    : [];
  const results = exhibitors.map((exhibitor, i) => ({
    exhibitorId: exhibitor.id,
    exhibitorName: exhibitor.exhibitorName,
    ...generated[i]
  }));
  
  return {
    success: true,
    total: results.length,
    succeeded: results.filter(r => r.success).length,
    failed: results.filter(r => !r.success).length,
    results: results
  };
}

// ========================================
// 認証メール送信
// ========================================
function sendAuthEmail(email, code) {
  const subject = `【ぶち癒しフェスタ東京】認証コードのお知らせ`;
  
  const body = `
認証コード: ${code}

ぶち癒しフェスタ東京 出展申込フォームをご利用いただきありがとうございます。

上記の認証コードを入力して、手続きを進めてください。

※このコードの有効期限は10分です。
※本メールにお心当たりがない場合は、破棄してください。

--------------------------------------------------
ぶち癒しフェスタ東京 実行委員会
--------------------------------------------------
  `.trim();
  
  MailApp.sendEmail({
    to: email,
    subject: subject,
    body: body,
    name: 'ぶち癒しフェスタ東京 実行委員会',
    replyTo: CONFIG.REPLY_TO_EMAIL
  });
}

/**
 * ★診断用★ DriveApp動作確認テスト
 * GASエディタから直接実行してください
 * 「実行ログ」で結果を確認できます
 */
function testDriveAccess() {
  console.log('=== DriveApp診断テスト開始 ===');
  console.log('フォルダID: ' + CONFIG.DRIVE_FOLDER_ID);
  
  try {
    // Step 1: フォルダ取得テスト
    console.log('Step 1: フォルダ取得中...');
    const folder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
    console.log('✅ フォルダ取得成功: ' + folder.getName());
    
    // Step 2: 権限確認
    console.log('Step 2: 権限確認中...');
    const access = folder.getSharingAccess();
    const permission = folder.getSharingPermission();
    console.log('共有設定: ' + access + ' / ' + permission);
    
    // Step 3: テストファイル作成
    console.log('Step 3: テストファイル作成中...');
    const testBlob = Utilities.newBlob('テストデータ', 'text/plain', 'test_' + Date.now() + '.txt');
    const testFile = folder.createFile(testBlob);
    console.log('✅ ファイル作成成功: ' + testFile.getName());
    
    // Step 4: テストファイル削除
    testFile.setTrashed(true);
    console.log('✅ テストファイル削除済み');
    
    console.log('=== 診断テスト完了: すべて正常 ===');
    return '成功';
    
  } catch (e) {
    console.error('❌ エラー発生: ' + e.message);
    console.error('スタックトレース: ' + e.stack);
    return 'エラー: ' + e.message;
  }
}

/**
 * ★診断用★ SlidesApp動作確認テスト
 * この関数を実行して、スライド作成権限を承認してください
 */
function testSlidesAccess() {
  console.log('=== SlidesApp診断テスト開始 ===');
  try {
    const pres = SlidesApp.create('【テスト】権限確認用スライド');
    console.log('✅ スライド作成成功 ID: ' + pres.getId());
    
    // 作成したゴミファイルを削除（DriveApp権限も確認）
    const file = DriveApp.getFileById(pres.getId());
    file.setTrashed(true);
    console.log('✅ テスト用スライドを削除しました');
    
    return '成功';
  } catch (e) {
    console.error('❌ エラー: ' + e.message);
    throw e;
  }
}

// ========================================
// スライド結合機能
// ========================================

/**
 * 複数のスライドプレゼンテーションを1つに結合
 * @param {string[]} presentationIds 
 * @param {string} title 
 */
function combinePresentations(presentationIds, title) {
  try {
    const combined = SlidesApp.create(title);
    const combinedId = combined.getId();
    const slideToKeep = combined.getSlides()[0]; // 作成時に自動生成される空白スライド
    
    let successCount = 0;
    for (const id of presentationIds) {
      if (!id) continue;
      try {
        const sourcePres = SlidesApp.openById(id);
        const sourceSlides = sourcePres.getSlides();
        if (sourceSlides.length > 0) {
          combined.appendSlide(sourceSlides[0]);
          successCount++;
        }
      } catch (err) {
        console.error(`Failed to copy slide from ${id}:`, err);
      }
    }
    
    // 最初の空スライドを削除（ただし追加が成功した場合のみ）
    if (successCount > 0 && slideToKeep) {
      slideToKeep.remove();
    }
    
    combined.saveAndClose();
    
    // フォルダ移動と共有設定（リンクを知っている全員が閲覧可能）
    try {
      const file = DriveApp.getFileById(combinedId);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      
      // SNS画像フォルダに移動
      const rootFolder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
      const folderName = 'SNS画像';
      let targetFolder;
      const folders = rootFolder.getFoldersByName(folderName);
      if (folders.hasNext()) {
        targetFolder = folders.next();
      } else {
        targetFolder = rootFolder.createFolder(folderName);
        targetFolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      }
      file.moveTo(targetFolder);
    } catch (e) {
      console.warn('Failed to move/share combined file (it may still exist in root):', e);
    }
    
    return {
      success: true,
      presentationId: combinedId,
      presentationUrl: `https://docs.google.com/presentation/d/${combinedId}/edit`,
      count: successCount
    };
  } catch (error) {
    console.error('combinePresentations error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 結合用の空スライドを作成して初期化
 */
function combinePresentationsInit(title, sourceId) {
  try {
    let combinedId;
    
    if (sourceId) {
      // テンプレートの縦横比を維持するためにコピーを作成
      const sourceFile = DriveApp.getFileById(sourceId);
      // generateExhibitorImage と同じ理由で、コピー先は実行アカウント自身のマイドライブにする
      const newFile = sourceFile.makeCopy(title, DriveApp.getRootFolder());
      combinedId = newFile.getId();
      
      const combined = SlidesApp.openById(combinedId);
      const slides = combined.getSlides();
      
      // 空白の仮スライドを追加し、元からあったスライドを全て削除
      // combinePresentationsCleanup() でこの最初の空スライドが削除される
      combined.appendSlide(SlidesApp.PredefinedLayout.BLANK);
      for (const slide of slides) {
        slide.remove();
      }
      combined.saveAndClose();
    } else {
      const combined = SlidesApp.create(title);
      combinedId = combined.getId();
    }
    
    // フォルダ移動と共有設定
    try {
      const file = DriveApp.getFileById(combinedId);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      
      const rootFolder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
      const folderName = 'SNS画像';
      let targetFolder;
      const folders = rootFolder.getFoldersByName(folderName);
      if (folders.hasNext()) {
        targetFolder = folders.next();
      } else {
        targetFolder = rootFolder.createFolder(folderName);
        targetFolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      }
      file.moveTo(targetFolder);
    } catch (e) {
      console.warn('Failed to move/share combined file', e);
    }
    
    return {
      success: true,
      presentationId: combinedId,
      presentationUrl: `https://docs.google.com/presentation/d/${combinedId}/edit`
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * 結合用スライドに既存のスライドを追加
 *
 * 画像生成は1つのファイルに複数人のスライドを入れるので、どのスライドかを slideIds（presentationIds と同じ並び）で
 * 受け取る。指定が無いもの（1人1ファイルだった頃の生成結果）は1枚目を使う。
 */
function combinePresentationsAppend(targetId, presentationIds, slideIds) {
  try {
    const combined = SlidesApp.openById(targetId);
    const sources = {}; // 同じファイルを何度も開かない
    let successCount = 0;
    
    presentationIds.forEach((id, i) => {
      if (!id) return;
      const slideId = slideIds && slideIds[i];
      try {
        const sourceSlides = sources[id] || (sources[id] = SlidesApp.openById(id).getSlides());
        const source = slideId
          ? sourceSlides.find(slide => slide.getObjectId() === slideId)
          : sourceSlides[0];
        if (!source) throw new Error(`スライドが見つかりません (${slideId || '1枚目'})`);
        combined.appendSlide(source);
        successCount++;
      } catch (err) {
        console.error(`Failed to copy slide from ${id}:`, err);
      }
    });
    
    combined.saveAndClose();
    return { success: true, count: successCount };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * 最終クリーンアップ（最初の空スライドを削除）
 */
function combinePresentationsCleanup(targetId) {
  try {
    const combined = SlidesApp.openById(targetId);
    const slides = combined.getSlides();
    if (slides.length > 1) {
      slides[0].remove(); // 最初の空スライドを削除
    }
    combined.saveAndClose();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

const FOLDER_IMAGES_CACHE_PREFIX = 'folder_images_';
const FOLDER_IMAGES_CACHE_SEC = 300; // 画像の入れ替えが反映されるまでの許容待ち時間
const FOLDER_IMAGES_CACHE_MAX_BYTES = 90000; // CacheServiceの上限(100KB)に対する余裕

/**
 * 指定されたフォルダ内の画像をスキャンして、正規化されたファイル名とIDのマップを返す
 * ファイル名が「番号_出展名.jpg」形式（例: 12_ぶち工房.jpg）の場合は、
 * 先頭の連番を除いた「出展名」でも照合できるよう別名キーも登録する。
 *
 * 共有設定はフォルダ単位で一度だけ行う。以前はファイル1件ごとに
 * getSharingAccess()/setSharing() を呼んでいたが、これはファイル数に比例して
 * Driveへの往復が増え、確認ページの初回表示が数十秒かかる原因になっていた。
 * フォルダを「リンクを知っている全員が閲覧可能」にしておけば、
 * 中のファイルはその設定を引き継ぐため、個別に触る必要がない。
 *
 * 走査結果はスクリプトキャッシュに置き、短時間に何人が開いてもDriveを叩き直さない。
 * skipCache=true で素通しできる。
 */
function getFolderImagesList(folderId, skipCache) {
  const cache = CacheService.getScriptCache();
  const cacheKey = FOLDER_IMAGES_CACHE_PREFIX + folderId;

  if (!skipCache) {
    try {
      const cached = cache.get(cacheKey);
      if (cached) return { success: true, images: JSON.parse(cached), cached: true };
    } catch (e) {
      console.warn('folder images cache read failed: ' + e.message);
    }
  }

  try {
    const folder = DriveApp.getFolderById(folderId);

    // フォルダごと公開しておき、中のファイルには個別に触らない
    ensureFolderIsLinkViewable(folder);

    const files = folder.getFiles();
    const imageMap = {};
    const aliasMap = {}; // 連番を除いた別名キー（実ファイル名の一致を優先するため後でマージ）

    while (files.hasNext()) {
      const file = files.next();
      const fileName = file.getName();

      // 拡張子を除去
      const nameWithoutExt = fileName.replace(/\.[^/.]+$/, "");

      // 正規化（記号・スペースを除去して小文字化）
      const normalized = normalizeName(nameWithoutExt);

      // 「番号_出展名」形式なら連番部分を除いたキーも作る
      const strippedName = stripLeadingNumber(nameWithoutExt);
      const normalizedStripped = strippedName ? normalizeName(strippedName) : "";

      if (normalized || normalizedStripped) {
        const fileId = file.getId();

        if (normalized) {
          imageMap[normalized] = fileId;
        }
        if (normalizedStripped && normalizedStripped !== normalized && !aliasMap[normalizedStripped]) {
          aliasMap[normalizedStripped] = fileId;
        }
      }
    }

    // 別名キーは、同名の正規キーが無い場合のみ採用する
    Object.keys(aliasMap).forEach(function (key) {
      if (!imageMap[key]) imageMap[key] = aliasMap[key];
    });

    try {
      const serialized = JSON.stringify(imageMap);
      if (serialized.length < FOLDER_IMAGES_CACHE_MAX_BYTES) {
        cache.put(cacheKey, serialized, FOLDER_IMAGES_CACHE_SEC);
      }
    } catch (e) {
      console.warn('folder images cache write failed: ' + e.message);
    }

    return { success: true, images: imageMap };
  } catch (error) {
    console.error('getFolderImagesList error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * フォルダを「リンクを知っている全員が閲覧可能」にする（すでにそうなら何もしない）
 * 失敗しても画像の照合自体は続けられるので、警告だけ残して処理を止めない。
 */
function ensureFolderIsLinkViewable(folder) {
  try {
    if (folder.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) {
      folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    }
  } catch (e) {
    console.warn('Failed to set sharing for folder: ' + e.message);
  }
}

/**
 * ファイル名の先頭に付いた連番（「12_」「3-」「01. 」など）を取り除く
 * 区切り文字が無い場合（例:「3期生ぶち工房」）は連番と判断せずそのまま返さない。
 * ※ この関数は worker/src/index.js の stripLeadingNumber と必ず一致させること
 */
function stripLeadingNumber(name) {
  if (!name) return "";
  const matched = String(name).match(/^[\s　]*[0-9０-９]+[\s　]*[_＿\-ー－–—.．・,、:：)）\]】][\s　]*(.+)$/);
  return matched ? matched[1] : "";
}

/**
 * Drive上の画像をJPEGに変換してBase64で返す
 * SNS投稿（Instagram）はJPEGのみ対応のため、PNG等はここで変換する。
 */
function getImageAsJpegBase64(fileId) {
  try {
    const file = DriveApp.getFileById(fileId);
    let blob = file.getBlob();

    if (blob.getContentType() !== 'image/jpeg') {
      blob = blob.getAs('image/jpeg');
    }

    return {
      success: true,
      mimeType: 'image/jpeg',
      base64: Utilities.base64Encode(blob.getBytes())
    };
  } catch (error) {
    console.error('getImageAsJpegBase64 error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 確認サイトの参照先候補フォルダ一覧を返す（管理画面用）
 * 画像保存ルート(CONFIG.DRIVE_FOLDER_ID)直下のサブフォルダを列挙し、
 * 各フォルダ内の画像枚数と最終更新日時も返す。
 * 管理者が「どのフォルダを確認ページで参照するか」をIDの手入力なしで選べるようにする。
 */
function listImageFolders() {
  try {
    const root = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
    const folders = root.getFolders();
    const list = [];

    while (folders.hasNext()) {
      const folder = folders.next();

      // フォルダ直下の画像ファイル数をカウント
      let imageCount = 0;
      const files = folder.getFiles();
      while (files.hasNext()) {
        const mime = files.next().getMimeType();
        if (mime && mime.indexOf('image/') === 0) imageCount++;
      }

      list.push({
        id: folder.getId(),
        name: folder.getName(),
        imageCount: imageCount,
        updated: folder.getLastUpdated().getTime()
      });
    }

    // 最終更新日時の新しい順に並べる
    list.sort(function (a, b) { return b.updated - a.updated; });

    return { success: true, folders: list, rootId: CONFIG.DRIVE_FOLDER_ID };
  } catch (error) {
    console.error('listImageFolders error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 照合用の正規化関数
 * スペース（全角半角）、ハイフン、アンダースコア、ドット、その他記号を除去
 * ファイル名に使えない記号（/ \ : * ? " < > |）は画像保存時に除去または「_」へ
 * 置換されるため、出展名側・ファイル名側の双方から取り除いてキーを一致させる。
 */
function normalizeName(name) {
  if (!name) return "";
  return String(name)
    .normalize('NFC') // Unicode正規化を追加（濁点・半濁点の差異を吸収）
    .replace(/[ 　\-_.\(\)（）!！?？｜|\/／\\＼:：*＊"＂”<＜>＞]/g, "") // 一般的な記号・スペース＋ファイル名禁止文字を削除
    .toLowerCase();
  // ※ この正規表現は worker/src/index.js の出展名正規化と必ず一致させること
}

// ========================================
// GASプロジェクトの自己更新（デプロイ）
// ========================================

/**
 * このスクリプト自身を、GitHub上の gas/ の内容へ更新する。
 *
 * サービスアカウントではApps Script APIの書き込みができない。アカウントごとの
 * 有効化設定（script.google.com/home/usersettings）を持てないためで、読み取りは
 * 通るのに書き込みだけが403になる。スクリプト自身のトークンなら所有アカウントの
 * 権限で動くので、更新をGAS側で行う。
 *
 * 取得元はこのリポジトリのmainに固定している。外部からコードを受け取らないので、
 * このエンドポイントを誰が呼んでも、公開済みのリポジトリの内容が反映されるだけになる。
 */
const SELF_UPDATE_RAW_BASE = 'https://raw.githubusercontent.com/bayashichan/buchiiyashi/main/';

/**
 * 反映対象のファイル。
 *
 * appsscript.json は意図的に含めない。マニフェストはWebアプリの公開設定
 * （誰がアクセスできるか）を持っており、リポジトリのコピーにはそれが無い。
 * 上書きすると公開URLが機能しなくなる。
 */
const SELF_UPDATE_FILES = [
  // aliases は「Apps Script側で同じ役割のファイルが別名になっている場合」の受け皿。
  // 名前が一致しないと既存ファイルを残したまま新しいファイルを作ってしまい、
  // 同じ関数が二重定義になってプロジェクト全体がコンパイルできなくなる。
  // 既定のスクリプト名は言語設定によって「コード」だったり「Code」だったりする。
  { path: 'gas/code.gs', name: 'code', type: 'SERVER_JS', aliases: ['code', 'コード', 'Code'] },
  { path: 'gas/mail_template.html', name: 'mail_template', type: 'HTML' },
  { path: 'gas/admin_mail_template.html', name: 'admin_mail_template', type: 'HTML' }
];

/**
 * リポジトリの内容をこのプロジェクトへ反映し、Webアプリを更新する。
 *
 * @param {string} accessToken Apps Script APIに使うトークン。管理画面からは
 *   所有アカウント本人のものが渡される。スクリプト自身のトークンは、Apps Scriptが
 *   自動作成した既定のCloudプロジェクトに紐づき、そのプロジェクトはGoogle管理で
 *   Apps Script APIを有効化できないため使えない。
 *   省略した場合は自分のトークンを使う（エディタから直接実行する場合用）。
 * @return {Object} 反映結果
 */
function selfUpdateFromRepo(accessToken) {
  const scriptId = ScriptApp.getScriptId();
  const token = accessToken || ScriptApp.getOAuthToken();

  // 1. 現在の内容
  const current = scriptApi(token, `projects/${scriptId}/content`);
  const currentFiles = current.files || [];

  // 2. リポジトリの最新を取得。書き込み先の名前は既存ファイルに合わせる
  const repoFiles = SELF_UPDATE_FILES.map(file => ({
    name: resolveTargetFileName(currentFiles, file),
    type: file.type,
    source: fetchRepoSource(file.path)
  }));

  // 3. 差分。何が上書きされるのかを管理画面に返すため
  const changedFiles = repoFiles.filter(file => {
    const currentFile = currentFiles.filter(f => f.name === file.name)[0];
    return normalizeSource(currentFile && currentFile.source) !== normalizeSource(file.source);
  }).map(file => file.name);

  // Apps Script側にしか無いファイル（エディタで直接追加されたもの）は消さずに残す
  const keptFiles = currentFiles.filter(f => !repoFiles.some(r => r.name === f.name));

  // 残すファイルの中に doPost を持つものがあると、書き込むcode.gsと二重定義になり
  // プロジェクト全体がコンパイルできなくなる。上書きする前に止める
  const duplicated = keptFiles.filter(f => f.type === 'SERVER_JS' && /function\s+doPost\s*\(/.test(f.source || ''));
  if (duplicated.length > 0) {
    throw new Error(
      `「${duplicated.map(f => f.name + '.gs').join('、')}」にも doPost があり、二重定義になるため中断しました。`
      + 'Apps Scriptエディタで不要な方を削除してから、もう一度お試しください。'
    );
  }

  let backupVersion = null;

  if (changedFiles.length > 0) {
    // 4. 上書きの前に、いまのコードをバージョンとして退避する。
    //    エディタで直接直した内容が入っていても、ここから復元できる。
    backupVersion = createScriptVersion(token, scriptId, '上書き前の自動バックアップ');

    // 5. 内容を差し替え
    scriptApi(token, `projects/${scriptId}/content`, 'put', {
      files: repoFiles.concat(keptFiles)
    });
  }

  // 6. 新しいバージョンを作成
  const versionNumber = createScriptVersion(token, scriptId, '管理画面からデプロイ');

  // 7. 既存のデプロイを新しいバージョンへ向ける（/exec のURLは変わらない）
  const deployments = updateScriptDeployments(token, scriptId, versionNumber);

  return {
    success: true,
    changedFiles: changedFiles,
    versionNumber: versionNumber,
    backupVersion: backupVersion,
    deployments: deployments,
    message: changedFiles.length > 0
      ? `${changedFiles.join(', ')} を更新し、バージョン${versionNumber}として公開しました`
      : `コードに変更はありませんでした。バージョン${versionNumber}として公開し直しました`
  };
}

/**
 * 書き込み先のファイル名を決める。
 *
 * 既定のスクリプト名は言語設定によって変わる（日本語なら「コード」）。
 * 名前が違うまま書き込むと、既存ファイルを残したまま別名のファイルを作ってしまい、
 * 同じ関数が二重定義になってプロジェクト全体がコンパイルできなくなる。
 * 同じ役割のファイルが既にあるなら、その名前をそのまま使う。
 */
function resolveTargetFileName(currentFiles, file) {
  const candidates = file.aliases || [file.name];

  for (let i = 0; i < candidates.length; i++) {
    const existing = currentFiles.filter(f => f.name === candidates[i])[0];
    if (existing) return existing.name;
  }
  return file.name;
}

/**
 * リポジトリからファイルの中身を取得する。
 *
 * 壊れた内容で自分を上書きすると、この関数ごと失われて元に戻せなくなる。
 * 取得できた内容が妥当かどうかを、書き込む前に確認する。
 */
function fetchRepoSource(path) {
  // rawはCDNキャッシュが効くため、毎回異なるURLにして最新を取りに行く
  const url = `${SELF_UPDATE_RAW_BASE}${path}?_=${Date.now()}`;
  const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });

  if (response.getResponseCode() !== 200) {
    throw new Error(`GitHubからの取得に失敗しました (${path}): ${response.getResponseCode()}`);
  }

  const source = response.getContentText();
  if (!source || source.length < 500) {
    throw new Error(`取得した内容が短すぎます (${path}): ${source.length}文字`);
  }
  // 通信途中で切れた内容で上書きしないよう、要となる記述が含まれているか確かめる
  if (path === 'gas/code.gs' && source.indexOf('function selfUpdateFromRepo') < 0) {
    throw new Error('取得したcode.gsに selfUpdateFromRepo が含まれていません。中断します');
  }

  return source;
}

// Apps Script API 呼び出しの共通処理
function scriptApi(token, path, method, body) {
  const options = {
    method: method || 'get',
    headers: { Authorization: `Bearer ${token}` },
    muteHttpExceptions: true
  };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }

  const response = UrlFetchApp.fetch(`https://script.googleapis.com/v1/${path}`, options);
  const code = response.getResponseCode();
  const text = response.getContentText();

  if (code < 200 || code >= 300) {
    throw new Error(`Apps Script API ${options.method.toUpperCase()} ${path} が失敗しました: ${code} ${text}`);
  }
  return JSON.parse(text);
}

// 新しいバージョンを作成して、そのバージョン番号を返す
function createScriptVersion(token, scriptId, description) {
  const version = scriptApi(token, `projects/${scriptId}/versions`, 'post', {
    description: `${description}: ${new Date().toISOString()}`
  });
  return version.versionNumber;
}

/**
 * 既存のデプロイを新しいバージョンへ向ける。
 *
 * 既存のデプロイを更新するので /exec のURLは変わらない。
 * バージョンを持たないHEAD（テスト用）デプロイは常に最新コードを返すため触らない。
 */
function updateScriptDeployments(token, scriptId, versionNumber) {
  const list = scriptApi(token, `projects/${scriptId}/deployments`);
  const results = [];

  (list.deployments || []).forEach(deployment => {
    const config = deployment.deploymentConfig || {};
    if (config.versionNumber === undefined || config.versionNumber === null) return;

    try {
      scriptApi(token, `projects/${scriptId}/deployments/${deployment.deploymentId}`, 'put', {
        deploymentConfig: {
          scriptId: scriptId,
          versionNumber: versionNumber,
          manifestFileName: config.manifestFileName || 'appsscript',
          description: config.description || ''
        }
      });
      results.push({ deploymentId: deployment.deploymentId, updated: true });
    } catch (error) {
      // 1つ失敗しても他のデプロイの更新は続ける。結果は管理画面に出す
      console.error(`Failed to update deployment ${deployment.deploymentId}:`, error);
      results.push({ deploymentId: deployment.deploymentId, updated: false, error: error.message });
    }
  });

  return results;
}

// 改行コードと末尾の空白の違いは差分とみなさない（Apps Script側で正規化されるため）
function normalizeSource(source) {
  return String(source || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
}
