/**
 * ぶち癒しフェスタ東京 メインスクリプト
 * 動的UI制御・バリデーション・料金計算・SNS自動判別
 */

// ========================================
// グローバル状態
// ========================================
let selectedBooth = null;
let selectedCategory = null;
let optionValues = {
    staff: 0,
    chairs: 0,
    power: false,
    partyCount: 0,
    secondaryPartyCount: 0
};
let snsLinkCount = 1;

// 画像アップロードを断念した理由。
// HEIC・容量超過・変換失敗など「画像だけが原因」で申込ごと弾かれるのを防ぐため、
// 理由が入っているときは写真なしでの送信を許可し、後から公式LINEで受け取る運用に切り替える。
let photoFallbackReason = '';

// 圧縮済みの画像（選択時に作り、送信時に使い回す）
let compressedPhoto = null;
// 圧縮処理の進行中Promise（圧縮完了前に送信されるのを防ぐ）
let photoProcessing = null;

// 送信できる画像サイズの上限。原本ではなく「圧縮後」のサイズに対して判定する。
const MAX_UPLOAD_SIZE = 8 * 1024 * 1024;
// デコードを試みる原本サイズの上限（端末のメモリ保護のための安全弁）
const MAX_DECODE_SIZE = 50 * 1024 * 1024;

// 公式LINE（画像を送っていただく窓口）
const OFFICIAL_LINE_URL = 'https://lin.ee/uqhsDx3';

// ========================================
// SNS判別パターン
// ========================================
const SNS_PATTERNS = [
    { pattern: /instagram\.com|instagr\.am/i, name: 'Instagram', color: '#E4405F' },
    { pattern: /youtube\.com|youtu\.be/i, name: 'YouTube', color: '#FF0000' },
    { pattern: /tiktok\.com/i, name: 'TikTok', color: '#000000' },
    { pattern: /ameblo\.jp|ameba\.jp/i, name: 'Ameblo', color: '#1F8742' },
    { pattern: /note\.com|note\.mu/i, name: 'note', color: '#41C9B4' },
    { pattern: /line\.me|lin\.ee/i, name: '公式LINE', color: '#00B900' },
    { pattern: /twitter\.com|x\.com/i, name: 'X(Twitter)', color: '#1DA1F2' },
    { pattern: /facebook\.com|fb\.com/i, name: 'Facebook', color: '#1877F2' },
    { pattern: /lit\.link/i, name: 'lit.link', color: '#28A0FF' },
    { pattern: /linktr\.ee/i, name: 'Linktree', color: '#43E55E' }
];

// リンクに使えない文字の検出パターン
// - 全角英数字・記号（！-｠）… IMEのまま入力するとリンクが機能しない
// - 全角スペース（　）
// - 半角コンマ（,）… SNSリンクでは使わないため
const INVALID_LINK_CHAR_PATTERN = /[！-｠　,]/;

function hasInvalidLinkChar(str) {
    return INVALID_LINK_CHAR_PATTERN.test(str);
}

// ========================================
// 初期化
// ========================================
// config.json読み込み完了後に初期化
window.addEventListener('configLoaded', () => {
    updateHeaderInfo();
    // 受付期間の外（開始前・終了後）なら、フォームの代わりに予告・受付終了の画面を出す。
    // フォームの初期化（空き状況の取得・LINE連携など）は、受付が始まってから行う
    if (applyApplicationPeriod()) {
        initApplicationForm();
    }
});

function initApplicationForm() {
    initCategories();
    initBoothAccordion();
    initCharCounters();
    initSnsInputs();
    initPhoneNumberInput();
    initPostalCodeSearch();
    initEmailConfirmation();
    initFileSizeCheck();
    initRepeaterSearch();
    updateOptionsUI();
    calculatePrice();
    initSpecialtyGenres();
    initSlidePreview();

    // LIFF初期化（取得中の表示を先に出してから開始する）
    renderLiffStatus();
    initLiff();
}

// 得意ジャンルのチェックボックス変更時に隠しinputを同期
function initSpecialtyGenres() {
    document.querySelectorAll('input[name="specialtyGenre"]').forEach(cb => {
        cb.addEventListener('change', updateSpecialtyGenresInput);
    });
}

function updateSpecialtyGenresInput() {
    const checked = [...document.querySelectorAll('input[name="specialtyGenre"]:checked')]
        .map(cb => cb.value).join('、');
    const hidden = document.getElementById('specialtyGenresInput');
    if (hidden) hidden.value = checked;
}

// ========================================
// LIFF (LINE Front-end Framework)
// ========================================
/**
 * LINE連携の状態。
 * status: 'pending'（取得中） | 'linked'（取得成功） | 'unlinked'（未ログイン） | 'error'（失敗）
 *
 * 以前はLIFFの取得に失敗しても黙って申込を通していたため、
 * LINE情報が空のままスプレッドシートに記録され、申込者も運営も気づけなかった。
 * 失敗を必ず状態として保持し、画面と送信データの両方に反映する。
 */
let liffState = { status: 'pending', userId: '', displayName: '', error: '' };

function setLiffState(next) {
    liffState = { ...liffState, ...next };

    // 隠しフィールドは送信データの入口なので、状態と必ず同期させる
    const userIdInput = document.getElementById('lineUserId');
    const displayNameInput = document.getElementById('lineDisplayName');
    if (userIdInput) userIdInput.value = liffState.userId || '';
    if (displayNameInput) displayNameInput.value = liffState.displayName || '';

    renderLiffStatus();
}

async function initLiff() {
    // LIFF IDが設定されていない場合はスキップ（通常のブラウザ動作）
    if (!CONFIG.liffId) {
        setLiffState({ status: 'error', error: 'liffId未設定' });
        return;
    }

    // 通信状況によっては一度失敗するため1回だけリトライする
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            await liff.init({ liffId: CONFIG.liffId });

            // 未ログインなら自動でLINEログインへ送る。
            // ここはページ読み込み直後で入力内容がまだ無いため、リダイレクトしても失うものがない。
            if (!liff.isLoggedIn()) {
                console.log('LIFF: 未ログインのためLINEログインへ遷移します');
                setLiffState({ status: 'unlinked', userId: '', displayName: '' });
                liff.login({ redirectUri: window.location.href });
                return;
            }

            const profile = await liff.getProfile();
            if (!profile || !profile.userId) {
                throw new Error('プロフィールにuserIdが含まれていません');
            }

            setLiffState({
                status: 'linked',
                userId: profile.userId,
                displayName: profile.displayName || '',
                error: '',
            });
            console.log('LIFF initialized. User:', profile.displayName);
            checkLineRepeater();
            return;
        } catch (err) {
            console.error(`LIFF initialization failed (attempt ${attempt})`, err);
            if (attempt === 2) {
                setLiffState({
                    status: 'error',
                    userId: '',
                    displayName: '',
                    error: String(err && err.message ? err.message : err).slice(0, 200),
                });
            }
        }
    }
}

/**
 * LINE連携の状態をフォーム冒頭に表示する。
 * 連携できていないことを申込者自身が気づける状態にするのが目的。
 */
function renderLiffStatus() {
    const box = document.getElementById('liffStatus');
    if (!box) return;

    if (liffState.status === 'linked') {
        box.className = 'mb-6 p-3 rounded-lg bg-green-50 border border-green-200 text-green-800 text-sm';
        box.innerHTML = `✓ LINE連携済み：<strong>${escapeHtml(liffState.displayName)}</strong> さん`;
        return;
    }

    if (liffState.status === 'pending') {
        box.className = 'mb-6 p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 text-sm';
        box.textContent = 'LINE情報を確認しています...';
        return;
    }

    // unlinked / error
    const reopenUrl = CONFIG.liffId ? `https://liff.line.me/${CONFIG.liffId}` : '';
    box.className = 'mb-6 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-sm';
    box.innerHTML = `
        <p class="font-bold">⚠ LINE情報を取得できていません</p>
        <p class="mt-1 leading-relaxed">このまま申し込むと、当日のご案内をLINEでお送りできません。
        公式LINEのリッチメニューから開き直してください。</p>
        ${reopenUrl ? `<a href="${reopenUrl}" class="inline-block mt-2 px-4 py-2 rounded-lg bg-[#06C755] text-white font-bold">LINEアプリで開き直す</a>` : ''}
    `;
}

function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

/**
 * 早割バナーの表示/非表示
 * periodStatus は申込の受付期間（getApplicationPeriod）。受付開始前は「期間中」ではなく締切だけを案内し、受付終了後は出さない
 */
function updateEarlyBirdBanner(periodStatus = 'open') {
    const deadline = new Date(CONFIG.earlyBirdDeadline);
    const now = new Date();
    const banner = document.getElementById('earlyBirdBanner');

    if (now > deadline || periodStatus === 'closed') {
        banner.style.display = 'none';
    } else {
        // 日付を「M/D」形式にする
        const month = deadline.getMonth() + 1;
        const date = deadline.getDate();
        const dateStr = `${month}/${date}`;

        // バナーのテキストを更新
        const badge = banner.querySelector('.early-bird-badge');
        if (badge) {
            badge.textContent = periodStatus === 'before'
                ? `🎉 早割は${dateStr}まで`
                : `🎉 早割期間中！${dateStr}まで`;
        }
    }
}



/**
 * 開催日時・場所の表示
 */
function updateHeaderInfo() {
    const container = document.getElementById('eventInfoContainer');
    const dateEl = document.getElementById('headerEventDateDisplay');
    const locationEl = document.getElementById('headerEventLocationDisplay');
    const titleEl = document.getElementById('eventTitle');

    // タイトル更新（eventNameが「第◯回」形式の場合はフルタイトルに変換）
    if (titleEl && CONFIG.eventName) {
        // 「第◯回」が含まれていればそれを使用、なければそのまま使用
        const eventNumber = CONFIG.eventName.match(/第.+回/)?.[0] || CONFIG.eventName;
        titleEl.textContent = `🌸 ${eventNumber}ぶち癒しフェスタin東京 🌸`;
    }

    if (CONFIG.eventDate || CONFIG.eventLocation) {
        container.classList.remove('hidden');

        if (CONFIG.eventDate) {
            dateEl.textContent = CONFIG.eventDate;
            dateEl.classList.remove('hidden');
        } else {
            dateEl.classList.add('hidden');
        }

        if (CONFIG.eventLocation) {
            locationEl.textContent = CONFIG.eventLocation;
            locationEl.classList.remove('hidden');
        } else {
            locationEl.classList.add('hidden');
        }
    } else {
        container.classList.add('hidden');
    }
}

/**
 * 早割期間中かどうか
 */
function isEarlyBird() {
    const deadline = new Date(CONFIG.earlyBirdDeadline);
    const now = new Date();
    return now <= deadline;
}

// ========================================
// 申込の受付期間（管理画面の「申込受付期間」）
// ========================================
// config.json の applicationStart / applicationEnd は日本時間の "2026-10-01 10:00:00" 形式。
// 端末のタイムゾーンに左右されないよう、日本時間として読む（worker/src/index.js の parseJstDateTime と同じ解釈）。
// 期間外の申込はWorkerも受け付けないので、端末の時計がずれていても申込が紛れ込むことはない。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

// "2026-10-01 10:00:00" → Date。空欄・読めない値は null（その側は制限なし）
function parseJstDateTime(text) {
    const m = String(text || '').trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const date = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}+09:00`);
    return Number.isNaN(date.getTime()) ? null : date;
}

// Date → "2026年10月1日（木）10:00"（日本時間）
function formatJstDateTime(date) {
    const jst = new Date(date.getTime() + JST_OFFSET_MS);
    const weekday = '日月火水木金土'[jst.getUTCDay()];
    const hh = String(jst.getUTCHours()).padStart(2, '0');
    const mm = String(jst.getUTCMinutes()).padStart(2, '0');
    return `${jst.getUTCFullYear()}年${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日（${weekday}）${hh}:${mm}`;
}

/**
 * いまが受付期間かどうか。{ status: 'before' | 'open' | 'closed', start, end }（start / end は Date か null）
 * 開始日時ちょうどから、終了日時まで受け付ける。未設定の側は制限なし（Workerの resolveApplicationPeriod と同じ判定）
 */
function getApplicationPeriod(now = new Date()) {
    const start = parseJstDateTime(CONFIG.applicationStart);
    const end = parseJstDateTime(CONFIG.applicationEnd);
    let status = 'open';
    if (start && now < start) status = 'before';
    else if (end && now > end) status = 'closed';
    return { status, start, end };
}

// 管理画面の「予告画面を確認」から開いたとき（?periodPreview=before|closed）は、期間に関係なくその画面を見せる。
// 見た目の確認用で、受付前・終了後にフォームを開ける使い方はできない
function getPeriodPreview() {
    const value = new URLSearchParams(window.location.search).get('periodPreview');
    return value === 'before' || value === 'closed' ? value : '';
}

// カウントダウンの setInterval と、タブに戻ったときに数え直す処理（止めるときに外す）
let periodCountdownTimer = null;
let periodCountdownTick = null;

/**
 * 受付期間に合わせて、フォームと予告・受付終了の画面を切り替える。受付中なら true。
 * それまでは body の period-checking でフォームを隠しておき、開始前に一瞬フォームが見えないようにしている
 */
function applyApplicationPeriod() {
    stopPeriodCountdown();

    const period = getApplicationPeriod();
    const preview = getPeriodPreview();
    const status = preview || period.status;
    const outside = status !== 'open';

    document.body.classList.remove('period-checking');
    document.body.classList.toggle('period-outside', outside);
    document.getElementById('periodNotice').classList.toggle('hidden', !outside);
    updateEarlyBirdBanner(status);
    renderApplicationDeadline(status === 'open' ? period.end : null);

    if (outside) {
        renderPeriodNotice(status, period, !!preview);
    }
    return !outside;
}

// 受付中のフォームのヘッダーに締切を出す（終了日時が未設定なら出さない）
function renderApplicationDeadline(end) {
    const el = document.getElementById('applicationDeadline');
    if (!el) return;
    el.textContent = end ? `📅 申込締切：${formatJstDateTime(end)}` : '';
    el.classList.toggle('hidden', !end);
}

// 予告（開始前）・受付終了の画面の中身
function renderPeriodNotice(status, period, isPreview) {
    const before = status === 'before';
    const { start, end } = period;
    const setText = (id, text) => { document.getElementById(id).textContent = text; };

    document.querySelector('#periodNotice .period-notice').classList.toggle('is-closed', !before);

    setText('periodNoticeEyebrow', before ? 'COMING SOON' : '受付終了');
    // 見出しはスマホで語の途中から折り返さないよう、改行位置を決めておく（CSSの white-space: pre-line）
    setText('periodNoticeTitle', before ? '出展者募集\n受付開始のお知らせ' : '出展申込の受付は\n終了しました');

    // 開始日時（開始前のみ）。未設定で予告画面になるのはプレビューのときだけなので、「未設定」と出して設定を促す
    document.getElementById('periodStartBox').classList.toggle('hidden', !before);
    const startText = document.getElementById('periodStartText');
    startText.textContent = start ? formatJstDateTime(start) : '未設定';
    startText.classList.toggle('is-unset', !start);

    // 受付期間（開始前は終了日時があるとき、終了後は常に）。スマホで日付の途中から折り返さないよう、日時ごとに改行する
    const rangeEl = document.getElementById('periodRangeText');
    let range = '';
    if (start && end) range = `受付期間\n${formatJstDateTime(start)} 〜\n${formatJstDateTime(end)}`;
    else if (end) range = `受付締切\n${formatJstDateTime(end)}`;
    rangeEl.textContent = range;
    rangeEl.classList.toggle('hidden', !range || (before && !end));

    if (before) {
        setText('periodNoticeBody', start
            ? '受付開始の時刻になると、このページがそのまま申込フォームに切り替わります。ページを開いたままお待ちいただけます。'
            : '受付開始の日時は、決まり次第お知らせします。');
        setText('periodLineLink', '公式LINEで最新情報を見る');
    } else {
        setText('periodNoticeBody', 'お申し込みいただいた皆さま、ありがとうございました。出展に関するお問い合わせは、公式LINEまでお願いいたします。');
        setText('periodLineLink', '公式LINEで問い合わせる');
    }
    document.getElementById('periodLineLink').href = OFFICIAL_LINE_URL;

    // プレビューで、この画面に載せる日時が未設定なら、どこで設定すれば表示されるかを案内する
    const hint = document.getElementById('periodPreviewHint');
    let hintText = '';
    if (isPreview && before && !start) {
        hintText = 'プレビュー表示：受付開始日時が未設定です。管理画面の「基本設定 → 申込受付期間」で保存すると、'
            + 'ここに開始日時とカウントダウンが表示されます（反映まで1〜2分）。';
    } else if (isPreview && !before && !end) {
        hintText = 'プレビュー表示：受付終了日時が未設定です。管理画面の「基本設定 → 申込受付期間」で保存すると、'
            + 'ここに受付期間が表示されます（反映まで1〜2分）。';
    }
    hint.textContent = hintText;
    hint.classList.toggle('hidden', !hintText);

    const countdown = document.getElementById('periodCountdown');
    const counting = before && start && start.getTime() > Date.now();
    countdown.classList.toggle('hidden', !counting);
    if (counting) startPeriodCountdown(start, isPreview);
}

/**
 * 受付開始までのカウントダウン。開始の時刻になったら、ページを開いたままでも申込フォームに切り替える
 * （プレビューでは切り替えない）。スリープ明け・タブの切り替え後も、端末の時計で残りを数え直す
 */
function startPeriodCountdown(start, isPreview) {
    const pad = n => String(n).padStart(2, '0');
    const tick = () => {
        const remainingSec = Math.max(0, Math.ceil((start.getTime() - Date.now()) / 1000));
        const days = Math.floor(remainingSec / 86400);
        document.getElementById('periodCountdownDays').textContent = days;
        document.getElementById('periodCountdownDaysUnit').classList.toggle('hidden', days === 0);
        document.getElementById('periodCountdownHours').textContent = pad(Math.floor(remainingSec % 86400 / 3600));
        document.getElementById('periodCountdownMinutes').textContent = pad(Math.floor(remainingSec % 3600 / 60));
        document.getElementById('periodCountdownSeconds').textContent = pad(remainingSec % 60);

        if (remainingSec > 0) return;
        stopPeriodCountdown();
        if (!isPreview && applyApplicationPeriod()) {
            initApplicationForm();
            window.scrollTo(0, 0);
        }
    };
    periodCountdownTimer = setInterval(tick, 1000);
    periodCountdownTick = tick;
    document.addEventListener('visibilitychange', tick);
    tick();
}

function stopPeriodCountdown() {
    if (periodCountdownTimer) clearInterval(periodCountdownTimer);
    if (periodCountdownTick) document.removeEventListener('visibilitychange', periodCountdownTick);
    periodCountdownTimer = null;
    periodCountdownTick = null;
}

// ========================================
// カテゴリ選択
// ========================================
function initCategories() {
    const container = document.getElementById('categoryButtons');

    CONFIG.categories.forEach(category => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'category-btn';
        btn.textContent = category;
        btn.onclick = () => selectCategory(category, btn);
        container.appendChild(btn);
    });
}

function selectCategory(category, btn) {
    // 全ボタンの選択解除
    document.querySelectorAll('.category-btn').forEach(b => {
        b.classList.remove('selected', 'bg-orange-500', 'text-white');
        b.classList.add('bg-gray-100');
    });

    // 選択
    btn.classList.add('selected');
    btn.classList.remove('bg-gray-100');
    selectedCategory = category;
    document.getElementById('categoryInput').value = category;

    // セッション禁止警告の更新
    updateSessionWarning();
}

// ========================================
// ブースアコーディオン
// ========================================
function initBoothAccordion() {
    const container = document.getElementById('boothAccordion');

    // location でグループ化
    const locations = [...new Set(CONFIG.booths.map(b => b.location))];

    locations.forEach(location => {
        const booths = CONFIG.booths.filter(b => b.location === location);

        // アコーディオンヘッダー
        const header = document.createElement('div');
        header.className = 'accordion-header';
        header.innerHTML = `
      <span class="font-bold">${location}</span>
      <span class="accordion-icon">▼</span>
    `;

        // アコーディオンコンテンツ
        const content = document.createElement('div');
        content.className = 'accordion-content';

        booths.forEach(booth => {
            const option = document.createElement('label');
            option.dataset.boothId = booth.id;
            renderBoothOption(option, booth);
            content.appendChild(option);
        });

        // クリックでトグル
        header.onclick = () => {
            header.classList.toggle('active');
            content.classList.toggle('open');
        };

        container.appendChild(header);
        container.appendChild(content);
    });

    // 定員のあるブースの空き状況を取りにいく。届くまでは config.json の満枠チェックだけで表示しておく
    loadBoothAvailability();
}

// ブース1件分の選択肢を描く（空き状況が届いたときに描き直せるよう、選択肢の要素ごとに作る）
function renderBoothOption(option, booth) {
    const earlyPrice = booth.prices.earlyBird;
    const regularPrice = booth.prices.regular;

    // 通常価格と早割価格が同じ場合は通常価格を併記しない
    let priceDisplay;
    if (isEarlyBird()) {
        if (earlyPrice === regularPrice) {
            priceDisplay = `¥${earlyPrice.toLocaleString()}`;
        } else {
            priceDisplay = `¥${earlyPrice.toLocaleString()} <span class="booth-price-early">(通常¥${regularPrice.toLocaleString()})</span>`;
        }
    } else {
        priceDisplay = `¥${regularPrice.toLocaleString()}`;
    }

    if (isBoothFull(booth) && isWaitlistEnabled()) {
        // 満枠でも、キャンセル待ちとして選べる（振込の案内は届かない）
        option.className = 'booth-option waitlist';
        option.innerHTML = `
        <input type="radio" name="boothRadio" value="${booth.id}" onchange="selectBooth('${booth.id}')">
        <span class="ml-2 flex-1">${booth.name}<span class="waitlist-badge">満枠・キャンセル待ち受付中</span></span>
      `;
    } else if (isBoothFull(booth)) {
        // 満枠でキャンセル待ちも締め切っている場合は選択不可
        option.className = 'booth-option sold-out';
        option.innerHTML = `
        <input type="radio" name="boothRadio" value="${booth.id}" disabled>
        <span class="ml-2 flex-1">${booth.name}</span>
        <span class="sold-out-badge">満枠</span>
      `;
    } else {
        option.className = 'booth-option';
        option.innerHTML = `
        <input type="radio" name="boothRadio" value="${booth.id}" onchange="selectBooth('${booth.id}')">
        <span class="ml-2 flex-1">${booth.name}${remainingBadgeHtml(booth)}</span>
        <span class="booth-price">${priceDisplay}</span>
      `;
    }
}

// ========================================
// 空き状況（定員・残枠）
// ========================================
// Workerから届いたブースごとの空き状況。{ [boothId]: { full, remaining?, few? } }
// 残りの枠数（remaining）は、管理画面で残枠を表示する設定のときだけ届く。
let boothAvailability = {};

// 定員（枠数）を設定したブースか（管理画面の満枠設定）
function hasBoothCapacity(booth) {
    return booth.capacity !== undefined && booth.capacity !== null && booth.capacity !== '';
}

/**
 * ブースの空き状況をWorkerから取る。
 * 定員を設定したブースが無ければ取りにいかない（config.json の満枠チェックだけで足りる）。
 * 取れなかったときもそのままの表示で続ける。申込の受付可否は、送信時にサーバー側で数えて決めるため、
 * ここで取れなくても定員を超えて受け付けることはない。
 */
async function loadBoothAvailability() {
    if (!CONFIG.workerUrl || !(CONFIG.booths.some(hasBoothCapacity) || getWorkshopSettings())) return;

    try {
        const response = await fetch(`${CONFIG.workerUrl}/api/public/booth-availability`);
        if (!response.ok) return;
        const result = await response.json();
        if (!result.success || !result.booths) return;

        const hadWorkshopSlot = selectedWorkshopSlot;
        boothAvailability = result.booths;
        workshopAvailability = result.workshop?.slots || {};
        refreshBoothOptions();

        // 選んでいたワークショップの時間帯が、すでに埋まっていた（ブースはそのまま選べている）
        if (hadWorkshopSlot && !selectedWorkshopSlot && selectedBooth) {
            alert('お選びのワークショップの時間帯は、受付を終了しました。お手数ですが、別の時間帯をお選びください。');
        }
    } catch (error) {
        console.warn('空き状況の取得に失敗（満枠チェックだけで表示します）:', error);
    }
}

// 空き状況が届いたら、選択肢を描き直す。選んでいたブースはそのまま（満枠で選べなくなったときだけ外す）
function refreshBoothOptions() {
    document.querySelectorAll('#boothAccordion .booth-option[data-booth-id]').forEach(option => {
        const booth = CONFIG.booths.find(b => b.id === option.dataset.boothId);
        if (booth) renderBoothOption(option, booth);
    });

    if (!selectedBooth) {
        updateWorkshopUI();
        return;
    }

    const radio = document.querySelector(`input[name="boothRadio"][value="${selectedBooth.id}"]`);
    if (radio && !radio.disabled) {
        radio.checked = true;
        radio.closest('.booth-option').classList.add('selected');
        // 満枠に変わっていれば、キャンセル待ちの案内と「お支払いなし」に切り替える
        document.getElementById('waitlistNotice').classList.toggle('hidden', !isWaitlistBooth());
        // ワークショップの空き・キャンセル待ちの注記も最新にする
        updateWorkshopUI();
        calculatePrice();
        return;
    }

    selectedBooth = null;
    document.getElementById('boothIdInput').value = '';
    document.getElementById('waitlistNotice').classList.add('hidden');
    document.getElementById('equipmentSection').classList.add('hidden');
    updateOptionsUI();
    updateSessionWarning();
    calculatePrice();
    alert('お選びのブースは満枠になり、受付を終了しました。お手数ですが、他のブースをお選びください。');
}

/**
 * ブースが満枠か。管理画面で満枠にチェックしたブースと、申込が定員に達したブース。
 */
function isBoothFull(booth) {
    return !!(booth && (booth.soldOut || boothAvailability[booth.id]?.full));
}

// 「残り◯枠」の表示。残枠を見せる設定のときだけ Worker から枠数が届く
function remainingBadgeHtml(booth) {
    const status = boothAvailability[booth.id];
    if (!status || typeof status.remaining !== 'number') return '';

    return status.few
        ? `<span class="remaining-badge few">残りわずか・あと${status.remaining}枠</span>`
        : `<span class="remaining-badge">残り${status.remaining}枠</span>`;
}

/**
 * 満枠のブースでキャンセル待ちを受け付けるか（管理画面の満枠設定）。
 * 未設定はオン扱い（Worker・管理画面と同じ判定）。
 */
function isWaitlistEnabled() {
    return CONFIG.waitlistEnabled !== false;
}

/**
 * 選んだブースがキャンセル待ちでの申込になるか。
 * キャンセル待ちには金額・振込の案内を出さない（誤って入金されるのを防ぐため）。
 */
function isWaitlistBooth() {
    return isBoothFull(selectedBooth);
}

// ========================================
// ワークショップブース（オプション）
// ========================================
// 選んだ時間帯（開始時刻 "11:00"）。利用しないときは空文字
let selectedWorkshopSlot = '';
// Workerから届いた時間帯ごとの空き。{ "11:00": { full } }
let workshopAvailability = {};

/**
 * ワークショップの設定（config.json の workshop）。受付がオフ・読めないときは null。
 * 時間帯は開始時刻・1枠の長さ・枠数から作る（Worker の workshopSettings と同じ規則）。
 */
function getWorkshopSettings() {
    const workshop = CONFIG.workshop;
    if (!workshop || workshop.enabled !== true) return null;

    const m = String(workshop.startTime ?? '11:00').trim().match(/^(\d{1,2}):(\d{2})$/);
    const slotMinutes = Number(workshop.slotMinutes ?? 90);
    const slotCount = Number(workshop.slotCount ?? 3);
    const price = Number(workshop.price);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59
        || !(Number.isInteger(slotMinutes) && slotMinutes > 0)
        || !(Number.isInteger(slotCount) && slotCount > 0)
        || !(Number.isInteger(price) && price >= 0)) {
        return null;
    }

    const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const start = Number(m[1]) * 60 + Number(m[2]);
    const slots = [];
    for (let i = 0; i < slotCount; i++) {
        const from = start + slotMinutes * i;
        const to = from + slotMinutes;
        if (to > 24 * 60) break;
        slots.push({ start: clock(from), label: `${clock(from)}〜${clock(to)}` });
    }

    return {
        price,
        slots,
        slotMinutes,
        tables: workshop.tables ?? 3,
        chairs: workshop.chairs ?? 6,
        boothIds: Array.isArray(workshop.boothIds) ? workshop.boothIds : null
    };
}

// 選んでいるブースで、ワークショップを付けられるか
function isWorkshopOffered() {
    const settings = getWorkshopSettings();
    return !!(settings && selectedBooth && (!settings.boothIds || settings.boothIds.includes(selectedBooth.id)));
}

function isWorkshopSlotFull(start) {
    return !!workshopAvailability[start]?.full;
}

// 選んでいる時間帯の { start, label }。選んでいなければ null
function getSelectedWorkshopSlot() {
    if (!selectedWorkshopSlot || !isWorkshopOffered()) return null;
    return getWorkshopSettings().slots.find(s => s.start === selectedWorkshopSlot) || null;
}

/**
 * ワークショップ欄を、選んでいるブース・設定・空き状況に合わせて描く。表示したら true。
 * 埋まった時間帯は選べない（キャンセル待ちの希望でも同じ）。選んでいた時間帯が埋まっていたら外す。
 */
function updateWorkshopUI() {
    const section = document.getElementById('optionWorkshop');
    const settings = getWorkshopSettings();

    if (!isWorkshopOffered()) {
        section.classList.add('hidden');
        resetWorkshopSelection();
        return false;
    }
    section.classList.remove('hidden');

    document.getElementById('workshopPriceText').textContent = `＋${settings.price.toLocaleString()}円`;
    document.getElementById('workshopMinutesText').textContent = settings.slotMinutes;
    document.getElementById('workshopTablesText').textContent = settings.tables;
    document.getElementById('workshopChairsText').textContent = settings.chairs;
    document.getElementById('workshopWaitlistNote').classList.toggle('hidden', !isWaitlistBooth());

    const allFull = settings.slots.every(slot => isWorkshopSlotFull(slot.start));
    document.getElementById('workshopFullNote').classList.toggle('hidden', !allFull);
    document.querySelector('input[name="wantWorkshop"][value="1"]').disabled = allFull;

    if (selectedWorkshopSlot && isWorkshopSlotFull(selectedWorkshopSlot)) {
        resetWorkshopSelection();
    }

    document.getElementById('workshopSlotList').innerHTML = settings.slots.map(slot => {
        const full = isWorkshopSlotFull(slot.start);
        const checked = slot.start === selectedWorkshopSlot;
        return `
        <label class="workshop-slot${full ? ' full' : ''}${checked ? ' selected' : ''}">
          <input type="radio" name="workshopSlotChoice" value="${slot.start}" ${full ? 'disabled' : ''} ${checked ? 'checked' : ''} onchange="selectWorkshopSlot('${slot.start}')">
          <span>${slot.label}</span>
          ${full ? '<span class="workshop-slot-badge">受付終了</span>' : ''}
        </label>`;
    }).join('');

    return true;
}

// 「利用する / 利用しない」の切り替え
function toggleWorkshopSlots() {
    const want = document.querySelector('input[name="wantWorkshop"]:checked')?.value === '1';
    document.getElementById('workshopSlotSection').classList.toggle('hidden', !want);
    if (!want) {
        selectedWorkshopSlot = '';
        document.querySelectorAll('#workshopSlotList .workshop-slot').forEach(el => el.classList.remove('selected'));
        document.querySelectorAll('input[name="workshopSlotChoice"]').forEach(input => { input.checked = false; });
    }
    calculatePrice();
}

function selectWorkshopSlot(start) {
    selectedWorkshopSlot = start;
    document.querySelectorAll('#workshopSlotList .workshop-slot').forEach(el => {
        el.classList.toggle('selected', el.querySelector('input').value === start);
    });
    calculatePrice();
}

// 「利用しない」に戻す（ブースを選び直したとき・選べなくなったとき）
function resetWorkshopSelection() {
    selectedWorkshopSlot = '';
    const none = document.querySelector('input[name="wantWorkshop"][value="0"]');
    if (none) none.checked = true;
    document.getElementById('workshopSlotSection')?.classList.add('hidden');
}

// 送信したら時間帯が先に埋まっていた。その時間帯を「受付終了」にして、選び直してもらう
function markWorkshopSlotTaken(start) {
    workshopAvailability = { ...workshopAvailability, [start]: { full: true } };
    updateWorkshopUI();
    calculatePrice();
}

// ========================================
// ブース選択処理
// ========================================
function selectBooth(boothId) {
    selectedBooth = CONFIG.booths.find(b => b.id === boothId);
    document.getElementById('boothIdInput').value = boothId;

    // 選択状態のスタイル更新
    document.querySelectorAll('.booth-option').forEach(opt => {
        opt.classList.remove('selected');
        if (opt.querySelector(`input[value="${boothId}"]`)) {
            opt.classList.add('selected');
        }
    });

    // オプション数値リセット
    optionValues.staff = 0;
    optionValues.chairs = 0;
    document.getElementById('staffValue').textContent = '1';
    document.getElementById('chairsValue').textContent = '1';
    document.getElementById('extraStaffInput').value = '0';
    document.getElementById('extraChairsInput').value = '0';

    // はい/いいえをリセット
    const wantStaffNo = document.querySelector('input[name="wantStaff"][value="0"]');
    const wantChairsNo = document.querySelector('input[name="wantChairs"][value="0"]');
    if (wantStaffNo) wantStaffNo.checked = true;
    if (wantChairsNo) wantChairsNo.checked = true;
    document.getElementById('staffCountSection').classList.add('hidden');
    document.getElementById('chairsCountSection').classList.add('hidden');

    // ボディケアブースの場合、持ち込み物品入力欄を表示
    const equipmentSection = document.getElementById('equipmentSection');
    if (boothId.startsWith('body_')) {
        equipmentSection.classList.remove('hidden');
    } else {
        equipmentSection.classList.add('hidden');
    }

    // キャンセル待ちになるブースなら、選んだ時点でその旨を出す
    document.getElementById('waitlistNotice').classList.toggle('hidden', !isWaitlistBooth());

    // ワークショップも、ほかのオプションと同じくブースを選び直したら「利用しない」に戻す
    resetWorkshopSelection();

    // UIとセッション警告を更新
    updateOptionsUI();
    updateSessionWarning();
    calculatePrice();
}

// ========================================
// オプションUI動的表示
// ========================================
function updateOptionsUI() {
    const staffSection = document.getElementById('optionStaff');
    const chairsSection = document.getElementById('optionChairs');
    const powerSection = document.getElementById('optionPower');
    const noOptionsMessage = document.getElementById('noOptionsMessage');

    // ワークショップ（選べるブースでだけ出る）
    const hasWorkshop = updateWorkshopUI();

    if (!selectedBooth) {
        // ブース未選択時はすべて非表示
        staffSection.classList.add('hidden');
        chairsSection.classList.add('hidden');
        powerSection.classList.add('hidden');
        noOptionsMessage.classList.remove('hidden');
        return;
    }

    const limits = selectedBooth.limits;
    let hasAnyOption = hasWorkshop;

    // 追加スタッフ
    if (limits.maxStaff > 0) {
        staffSection.classList.remove('hidden');
        document.getElementById('staffMax').textContent = limits.maxStaff;
        hasAnyOption = true;
    } else {
        staffSection.classList.add('hidden');
    }

    // 追加椅子
    if (limits.maxChairs > 0) {
        chairsSection.classList.remove('hidden');
        document.getElementById('chairsMax').textContent = limits.maxChairs;
        hasAnyOption = true;
    } else {
        chairsSection.classList.add('hidden');
    }

    // 電源
    if (limits.allowPower) {
        powerSection.classList.remove('hidden');
        hasAnyOption = true;
    } else {
        powerSection.classList.add('hidden');
    }

    // オプションがない場合のメッセージ
    if (hasAnyOption) {
        noOptionsMessage.classList.add('hidden');
    } else {
        noOptionsMessage.classList.remove('hidden');
    }
}

// ========================================
// セッション禁止警告
// ========================================
function updateSessionWarning() {
    const warning = document.getElementById('sessionWarning');

    if (!selectedBooth || !selectedCategory) {
        warning.classList.remove('visible');
        return;
    }

    // 物販ブース + セッション系カテゴリ の場合に警告
    const isSessionCategory = ['占い・スピリチュアル', 'ボディケア・美容'].includes(selectedCategory);

    if (selectedBooth.prohibitSession && isSessionCategory) {
        warning.classList.add('visible');
    } else {
        warning.classList.remove('visible');
    }
}

// ========================================
// オプション切り替え
// ========================================
function toggleStaffCount() {
    const section = document.getElementById('staffCountSection');
    const wantStaff = document.querySelector('input[name="wantStaff"]:checked')?.value === '1';

    if (wantStaff) {
        section.classList.remove('hidden');
        optionValues.staff = 1;
        document.getElementById('staffValue').textContent = '1';
        document.getElementById('extraStaffInput').value = '1';
    } else {
        section.classList.add('hidden');
        optionValues.staff = 0;
        document.getElementById('extraStaffInput').value = '0';
    }

    calculatePrice();
}

function toggleChairsCount() {
    const section = document.getElementById('chairsCountSection');
    const wantChairs = document.querySelector('input[name="wantChairs"]:checked')?.value === '1';

    if (wantChairs) {
        section.classList.remove('hidden');
        optionValues.chairs = 1;
        document.getElementById('chairsValue').textContent = '1';
        document.getElementById('extraChairsInput').value = '1';
    } else {
        section.classList.add('hidden');
        optionValues.chairs = 0;
        document.getElementById('extraChairsInput').value = '0';
    }

    calculatePrice();
}

// ========================================
// 数量調整
// ========================================
function adjustQuantity(type, delta) {
    if (!selectedBooth) return;

    const limits = selectedBooth.limits;
    let max, current, valueEl, inputEl;

    if (type === 'staff') {
        max = limits.maxStaff;
        current = optionValues.staff;
        valueEl = document.getElementById('staffValue');
        inputEl = document.getElementById('extraStaffInput');
    } else if (type === 'chairs') {
        max = limits.maxChairs;
        current = optionValues.chairs;
        valueEl = document.getElementById('chairsValue');
        inputEl = document.getElementById('extraChairsInput');
    }

    const newValue = Math.max(1, Math.min(max, current + delta));
    optionValues[type] = newValue;
    valueEl.textContent = newValue;
    inputEl.value = newValue;

    calculatePrice();
}

// ========================================
// 懇親会・二次会
// ========================================
function togglePartyCount() {
    const section = document.getElementById('partyCountSection');
    const attending = document.querySelector('input[name="partyAttend"]:checked')?.value === '出席';

    if (attending) {
        section.classList.remove('hidden');
        optionValues.partyCount = 1;
        document.getElementById('partyValue').textContent = '1';
        document.getElementById('partyCountInput').value = '1';
    } else {
        section.classList.add('hidden');
        optionValues.partyCount = 0;
        document.getElementById('partyCountInput').value = '0';
    }

    calculatePrice();
}

function toggleSecondaryPartyCount() {
    const section = document.getElementById('secondaryPartyCountSection');
    const attending = document.querySelector('input[name="secondaryPartyAttend"]:checked')?.value === '出席';

    if (attending) {
        section.classList.remove('hidden');
        optionValues.secondaryPartyCount = 1;
        document.getElementById('secondaryValue').textContent = '1';
        document.getElementById('secondaryPartyCountInput').value = '1';
    } else {
        section.classList.add('hidden');
        optionValues.secondaryPartyCount = 0;
        document.getElementById('secondaryPartyCountInput').value = '0';
    }
    // 二次会は料金計算に含めない
}

function adjustPartyCount(type, delta) {
    let current, valueEl, inputEl;

    if (type === 'party') {
        current = optionValues.partyCount;
        valueEl = document.getElementById('partyValue');
        inputEl = document.getElementById('partyCountInput');
    } else {
        current = optionValues.secondaryPartyCount;
        valueEl = document.getElementById('secondaryValue');
        inputEl = document.getElementById('secondaryPartyCountInput');
    }

    const newValue = Math.max(1, current + delta); // 最低1名

    if (type === 'party') {
        optionValues.partyCount = newValue;
    } else {
        optionValues.secondaryPartyCount = newValue;
    }

    valueEl.textContent = newValue;
    inputEl.value = newValue;

    if (type === 'party') {
        calculatePrice();
    }
    // 二次会は料金計算に含めない
}

// ========================================
// スタンプラリー景品
// ========================================
function togglePrizeInput() {
    const section = document.getElementById('prizeInputSection');
    const hasPrize = document.querySelector('input[name="stampRallyPrize"]:checked')?.value === 'ある';

    if (hasPrize) {
        section.classList.remove('hidden');
    } else {
        section.classList.add('hidden');
    }
}

// ========================================
// 規約モーダル
// ========================================
function showTerms() {
    document.getElementById('termsModal').classList.remove('hidden');
}

function hideTerms() {
    document.getElementById('termsModal').classList.add('hidden');
    // 規約を開いた後にチェックボックスを有効化
    const cb = document.getElementById('agreeTermsCheckbox');
    if (cb) {
        cb.disabled = false;
        cb.classList.remove('opacity-50', 'cursor-not-allowed');
        cb.classList.add('cursor-pointer');
        const text = document.getElementById('agreeTermsText');
        if (text) {
            text.classList.remove('opacity-40', 'cursor-not-allowed');
        }
        const hint = document.getElementById('termsHint');
        if (hint) hint.classList.add('hidden');
    }
}

// ========================================
// 料金計算（二次会は除外）
// ========================================
// ========================================
// 料金計算（二次会は除外）
// ========================================
function calculatePrice() {
    const breakdown = [];
    let total = 0;

    if (selectedBooth) {
        // ブース料金
        const boothPrice = isEarlyBird()
            ? selectedBooth.prices.earlyBird
            : selectedBooth.prices.regular;

        breakdown.push(`${selectedBooth.name}: ¥${boothPrice.toLocaleString()}`);
        total += boothPrice;

        // 追加スタッフ
        if (optionValues.staff > 0) {
            const staffCost = optionValues.staff * CONFIG.unitPrices.staff;
            breakdown.push(`追加スタッフ×${optionValues.staff}: ¥${staffCost.toLocaleString()}`);
            total += staffCost;
        }

        // 追加椅子
        if (optionValues.chairs > 0) {
            const chairsCost = optionValues.chairs * CONFIG.unitPrices.chair;
            breakdown.push(`追加椅子×${optionValues.chairs}: ¥${chairsCost.toLocaleString()}`);
            total += chairsCost;
        }

        // 電源
        const usePower = document.querySelector('input[name="usePower"]:checked')?.value === '1';
        if (usePower && selectedBooth.limits.allowPower) {
            breakdown.push(`電源使用: ¥${CONFIG.unitPrices.power.toLocaleString()}`);
            total += CONFIG.unitPrices.power;
            optionValues.power = true;
        } else {
            optionValues.power = false;
        }

        // ワークショップ
        if (getSelectedWorkshopSlot()) {
            const workshopPrice = getWorkshopSettings().price;
            breakdown.push(`ワークショップ: ¥${workshopPrice.toLocaleString()}`);
            total += workshopPrice;
        }
    }

    // 懇親会（二次会は料金計算に含めない）
    if (optionValues.partyCount > 0) {
        const partyCost = optionValues.partyCount * CONFIG.unitPrices.party;
        breakdown.push(`懇親会×${optionValues.partyCount}: ¥${partyCost.toLocaleString()}`);
        total += partyCost;
    }

    // キャンセル待ちは出展が確定していないので、支払う金額として見せない（ワークショップも希望のため加算しない）
    if (isWaitlistBooth()) {
        document.getElementById('priceBreakdown').textContent = 'キャンセル待ち（現時点でのお支払いはありません）';
        document.getElementById('totalPrice').textContent = 'なし';
        return;
    }

    // 表示更新
    document.getElementById('priceBreakdown').textContent = breakdown.length > 0
        ? breakdown.join(' + ')
        : 'ブースを選択してください';
    document.getElementById('totalPrice').textContent = `¥${total.toLocaleString()}`;
}

// ========================================
// SNS入力
// ========================================
function initSnsInputs() {
    const container = document.getElementById('snsLinksContainer');
    const addBtn = document.getElementById('addSnsBtn');

    // 既存の入力欄にイベントリスナーを設定
    container.querySelectorAll('.sns-input').forEach(input => {
        input.addEventListener('input', handleSnsInput);
    });

    // 追加ボタン
    addBtn.addEventListener('click', () => {
        if (snsLinkCount >= 6) return; // 最大6つ

        snsLinkCount++;
        const row = document.createElement('div');
        row.className = 'sns-link-row';
        row.innerHTML = `
      <div class="sns-link-main flex gap-2">
        <span class="sns-badge" data-index="${snsLinkCount - 1}">未入力</span>
        <input type="url" name="snsLink${snsLinkCount}" class="input-field flex-1 sns-input" data-index="${snsLinkCount - 1}" placeholder="https://...">
        <button type="button" class="text-red-500 hover:text-red-700 px-2" onclick="removeSnsRow(this)">✕</button>
      </div>
      <p class="sns-fullwidth-warning" data-index="${snsLinkCount - 1}" style="display:none;">⚠️ 使えない文字（全角文字・コンマ）が含まれています。リンクは半角で入力してください。</p>
    `;
        container.appendChild(row);

        // 新しい入力欄にイベントリスナー
        row.querySelector('.sns-input').addEventListener('input', handleSnsInput);

        if (snsLinkCount >= 6) {
            addBtn.style.display = 'none';
        }
    });
}

function handleSnsInput(e) {
    const url = e.target.value;
    const index = e.target.dataset.index;
    const badge = document.querySelector(`.sns-badge[data-index="${index}"]`);
    const warning = document.querySelector(`.sns-fullwidth-warning[data-index="${index}"]`);

    // リンクに使えない文字（全角文字・半角コンマ）のチェック
    if (warning) {
        if (hasInvalidLinkChar(url)) {
            warning.style.display = 'block';
            e.target.classList.add('border-red-500');
        } else {
            warning.style.display = 'none';
            e.target.classList.remove('border-red-500');
        }
    }

    if (!url) {
        badge.textContent = '未入力';
        badge.style.backgroundColor = '#e5e7eb';
        badge.style.color = '#6b7280';
        return;
    }

    // SNS判別
    let detected = null;
    for (const sns of SNS_PATTERNS) {
        if (sns.pattern.test(url)) {
            detected = sns;
            break;
        }
    }

    if (detected) {
        badge.textContent = detected.name;
        badge.style.backgroundColor = detected.color;
        badge.style.color = 'white';
    } else {
        badge.textContent = 'HP';
        badge.style.backgroundColor = '#6366f1';
        badge.style.color = 'white';
    }
}

function removeSnsRow(btn) {
    const row = btn.closest('.sns-link-row');
    row.remove();
    snsLinkCount--;
    document.getElementById('addSnsBtn').style.display = 'block';
}

// SNSリンク入力欄を追加（リピーター検索用）
function addSnsLinkInput(url = '') {
    const container = document.getElementById('snsLinksContainer');
    const addBtn = document.getElementById('addSnsBtn');

    if (snsLinkCount >= 6) return; // 最大6つ

    snsLinkCount++;
    const row = document.createElement('div');
    row.className = 'sns-link-row';
    row.innerHTML = `
      <div class="sns-link-main flex gap-2">
        <span class="sns-badge" data-index="${snsLinkCount - 1}">未入力</span>
        <input type="url" name="snsLink${snsLinkCount}" class="input-field flex-1 sns-input" data-index="${snsLinkCount - 1}" placeholder="https://..." value="${url}">
        <button type="button" class="text-red-500 hover:text-red-700 px-2" onclick="removeSnsRow(this)">✕</button>
      </div>
      <p class="sns-fullwidth-warning" data-index="${snsLinkCount - 1}" style="display:none;">⚠️ 使えない文字（全角文字・コンマ）が含まれています。リンクは半角で入力してください。</p>
    `;
    container.appendChild(row);

    // 入力欄にイベントリスナー
    const input = row.querySelector('.sns-input');
    input.addEventListener('input', handleSnsInput);

    // 既存の値があれば、バッジを更新
    if (url) {
        input.dispatchEvent(new Event('input'));
    }

    if (snsLinkCount >= 6) {
        addBtn.style.display = 'none';
    }
}

// ========================================
// 文字数カウンター
// ========================================
function initCharCounters() {
    const fields = [
        { name: 'menuName', counterId: 'menuNameCount', max: 100 },
        { name: 'selfIntro', counterId: 'selfIntroCount', max: 200 },
        { name: 'shortPR', counterId: 'shortPRCount', max: 35 }
    ];

    fields.forEach(field => {
        const input = document.querySelector(`[name="${field.name}"]`);
        const counter = document.getElementById(field.counterId);

        input.addEventListener('input', () => {
            const len = input.value.length;
            counter.textContent = len;
            counter.parentElement.classList.toggle('over', len > field.max);
        });
    });
}



// ========================================
// バリデーション
// ========================================
function validateForm() {
    const form = document.getElementById('applicationForm');
    const errors = [];

    // 必須フィールド
    const requiredFields = [
        { name: 'name', label: 'お名前' },
        { name: 'furigana', label: 'ふりがな' },
        { name: 'postalCode', label: '郵便番号' },
        { name: 'address', label: 'ご住所' },
        { name: 'email', label: 'メールアドレス' },
        { name: 'exhibitorName', label: '出展名' },
        { name: 'menuName', label: '出展メニュー名' },
        { name: 'selfIntro', label: '自己紹介' },
        { name: 'shortPR', label: '一言PR' }
    ];

    requiredFields.forEach(field => {
        const input = form.querySelector(`[name="${field.name}"]`);
        if (!input.value.trim()) {
            errors.push(`${field.label}を入力してください`);
            input.classList.add('border-red-500');
        } else {
            input.classList.remove('border-red-500');
        }
    });

    // カテゴリ
    if (!selectedCategory) {
        errors.push('出展カテゴリを選択してください');
    }

    // ブース
    if (!selectedBooth) {
        errors.push('出展ブースタイプを選択してください');
    }

    // ワークショップ（「利用する」なら時間帯が必要）
    const wantWorkshop = document.querySelector('input[name="wantWorkshop"]:checked')?.value === '1';
    if (isWorkshopOffered() && wantWorkshop && !getSelectedWorkshopSlot()) {
        errors.push('ワークショップブースの時間帯を選択してください');
    }

    // 写真
    const photoInput = form.querySelector('[name="profileImage"]');
    // 写真再利用の場合はチェックを緩和
    const usePrevious = form.querySelector('[name="usePreviousPhoto"]')?.checked;

    // 画像を取り込めなかった場合（photoFallbackReason）は、写真なしでの申込を許可する。
    // 写真は後から公式LINEで回収できるが、申込機会は取り戻せないため。
    // サイズ上限は選択時に「圧縮後のサイズ」で判定済みなので、ここでは選択の有無だけ見る。
    if (!usePrevious && !photoFallbackReason) {
        if (!photoInput.files || photoInput.files.length === 0) {
            errors.push('ご自身の写真をアップロードしてください');
        }
    }

    // 写真掲載可否
    const photoPermission = form.querySelector('input[name="photoPermission"]:checked');
    if (!photoPermission) {
        errors.push('写真のSNS投稿への掲載可否を選択してください');
    }

    // 規約同意
    const agreeTerms = form.querySelector('input[name="agreeTerms"]');
    if (!agreeTerms.checked) {
        errors.push('出展規約への同意が必要です');
    }

    // メールアドレス形式
    const emailInput = form.querySelector('[name="email"]');
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (emailInput.value && !emailRegex.test(emailInput.value)) {
        errors.push('メールアドレスの形式が正しくありません');
    }

    // メールアドレス確認一致チェック
    const emailConfirmInput = form.querySelector('[name="emailConfirm"]');
    if (emailInput.value !== emailConfirmInput.value) {
        errors.push('メールアドレスが一致しません');
        emailConfirmInput.classList.add('border-red-500');
    } else {
        emailConfirmInput.classList.remove('border-red-500');
    }

    // 出展名はスライドの帯に2行まで。改行は1か所だけにしてもらう
    if (normalizeSlideName(form.querySelector('[name="exhibitorName"]').value).split('\n').length > 2) {
        errors.push('出展名の改行は1か所まで（2行まで）にしてください');
    }

    // 文字数制限
    if (form.querySelector('[name="menuName"]').value.length > 100) {
        errors.push('出展メニュー名は100文字以内で入力してください');
    }
    if (form.querySelector('[name="selfIntro"]').value.length > 200) {
        errors.push('自己紹介は200文字以内で入力してください');
    }
    if (form.querySelector('[name="shortPR"]').value.length > 35) {
        errors.push('一言PRは35文字以内で入力してください');
    }

    // SNSリンクに使えない文字（全角文字・半角コンマ）のチェック
    let hasInvalidLink = false;
    form.querySelectorAll('.sns-input').forEach(input => {
        if (input.value && hasInvalidLinkChar(input.value)) {
            hasInvalidLink = true;
            input.classList.add('border-red-500');
        }
    });
    if (hasInvalidLink) {
        errors.push('SNSリンクに使えない文字（全角文字・コンマ）が含まれています。半角で入力してください');
    }

    return errors;
}

// ========================================
// フォーム送信
// ========================================
/**
 * 「確認して申し込む」ボタン。入力チェックを通ったら、送信前に最終確認画面を出す。
 * 送信そのものは確認画面の「この内容で申し込む」（confirmAndSubmit）から行う。
 */
async function submitForm() {
    const errors = validateForm();

    if (errors.length > 0) {
        alert('入力エラー:\n\n' + errors.join('\n'));
        return;
    }

    await openConfirmModal();
}

async function confirmAndSubmit() {
    const confirmBtn = document.getElementById('confirmSubmitBtn');
    if (confirmBtn) confirmBtn.disabled = true;
    closeConfirmModal();
    try {
        await sendApplication();
    } finally {
        if (confirmBtn) confirmBtn.disabled = false;
    }
}

async function sendApplication() {
    // ローディング表示
    document.getElementById('loadingOverlay').classList.add('visible');
    document.getElementById('submitBtn').disabled = true;

    try {
        const form = document.getElementById('applicationForm');
        const formData = new FormData(form);

        // 出展名: スライド以外（メール・SNS投稿文・確認サイトなど）では1行で使うため、
        // 改行位置の指定はスライド用として別に送る
        const slideName = normalizeSlideName(formData.get('exhibitorName'));
        formData.set('exhibitorName', joinSlideNameLines(slideName));
        formData.set('exhibitorNameSlide', slideName.includes('\n') ? slideName : '');

        // 電話番号・郵便番号: 先頭0が落ちない形にそろえて送る（スプレッドシート・自動返信の表記用）
        formData.set('phoneNumber', normalizePhoneNumber(formData.get('phoneNumber')));
        formData.set('postalCode', normalizePostalCode(formData.get('postalCode')));

        // 追加データ
        formData.append('boothId', selectedBooth.id);
        formData.append('boothName', selectedBooth.name);
        formData.append('category', selectedCategory);
        formData.append('isEarlyBird', isEarlyBird() ? '1' : '0');
        // 満枠のブースはキャンセル待ちとして受け付ける（Worker側でも最新の設定で確かめる）
        formData.append('waitlist', isWaitlistBooth() ? '1' : '0');

        // 料金計算結果
        const boothPrice = isEarlyBird()
            ? selectedBooth.prices.earlyBird
            : selectedBooth.prices.regular;
        formData.append('boothPrice', boothPrice);
        formData.append('extraStaff', optionValues.staff);
        formData.append('extraChairs', optionValues.chairs);
        formData.append('usePower', optionValues.power ? '1' : '0');
        formData.append('partyCount', optionValues.partyCount);
        formData.append('secondaryPartyCount', optionValues.secondaryPartyCount);

        // ワークショップは時間帯（開始時刻）だけ送る。表記・料金はWorkerが最新の設定から付ける
        formData.delete('wantWorkshop');
        formData.delete('workshopSlotChoice');
        const workshopSlot = getSelectedWorkshopSlot();
        if (workshopSlot) formData.append('workshopSlot', workshopSlot.start);

        // 得意ジャンルを収集（チェックされた項目をカンマ区切りに）
        const checkedGenres = [...document.querySelectorAll('input[name="specialtyGenre"]:checked')]
            .map(cb => cb.value).join('、');
        formData.set('specialtyGenres', checkedGenres);

        // 事前予約
        const advanceReservation = document.querySelector('input[name="advanceReservation"]:checked')?.value || '不可';
        formData.set('advanceReservation', advanceReservation);

        // SNSリンクを収集
        const snsLinks = [];
        document.querySelectorAll('.sns-input').forEach((input, index) => {
            if (input.value) {
                const badge = document.querySelector(`.sns-badge[data-index="${index}"]`);
                snsLinks.push({
                    type: badge?.textContent || 'HP',
                    url: input.value
                });
            }
        });
        formData.append('snsLinks', JSON.stringify(snsLinks));

        // スプレッドシートID設定
        if (CONFIG.currentSpreadsheetId) {
            formData.append('currentSpreadsheetId', CONFIG.currentSpreadsheetId);
        }
        if (CONFIG.databaseSpreadsheetId) {
            formData.append('databaseSpreadsheetId', CONFIG.databaseSpreadsheetId);
        }
        // イベント名（マスターDBの「開催回」列用）
        if (CONFIG.eventName) {
            formData.append('eventName', CONFIG.eventName);
        }

        // 画像処理 (Base64変換)
        // 画像の失敗で申込ごと落とさない。変換に失敗しても理由を添えて送信を続行し、
        // 写真は後から公式LINEで受け取る運用に切り替える。
        let imageUploadError = photoFallbackReason;
        const photoInput = form.querySelector('[name="profileImage"]');

        if (photoInput.files && photoInput.files.length > 0) {
            // 選択時の圧縮がまだ終わっていなければ待つ
            if (photoProcessing) {
                await photoProcessing;
                imageUploadError = photoFallbackReason;
            }

            if (compressedPhoto) {
                // 選択時に圧縮済み（サイズ判定もその結果に対して実施済み）
                formData.append('profileImageBase64', compressedPhoto.base64);
                formData.append('profileImageMimeType', compressedPhoto.mimeType);
                formData.append('profileImageName', compressedPhoto.name);
                imageUploadError = '';
                // 圧縮版を送るので原本は不要。載せたままだと回線を二重に使い、
                // 通信タイムアウトの原因になる。
                formData.delete('profileImage');
            } else if (!imageUploadError) {
                // 選択イベントを経ずにファイルが入っている場合の保険
                // 元ファイルは formData に残るので、Worker 側の変換にフォールバックできる
                try {
                    const base64Data = await convertFileToBase64(photoInput.files[0]);
                    formData.append('profileImageBase64', base64Data.base64);
                    formData.append('profileImageMimeType', base64Data.mimeType);
                    formData.append('profileImageName', base64Data.name);
                } catch (imageError) {
                    console.error('Image processing error:', imageError);
                    imageUploadError = `ブラウザでの画像変換に失敗: ${imageError.message || '不明なエラー'}`;
                }
            }

            // 圧縮できなかった場合、原本はWorker側の変換にフォールバックさせる。
            // ただしWorkerが扱えないサイズの原本は送っても捨てられるだけなので外す。
            if (imageUploadError && photoInput.files[0].size > MAX_UPLOAD_SIZE) {
                formData.delete('profileImage');
            }
        }
        formData.append('imageUploadError', imageUploadError);

        // LIFFデータ
        // 連携状態も一緒に送る。空で届いたときに「どこで失敗したか」が残るようにするため。
        formData.append('lineUserId', liffState.userId || '');
        formData.append('lineDisplayName', liffState.displayName || '');
        formData.append('lineLinkStatus', liffState.status);
        formData.append('lineLinkError', liffState.error || '');

        // APIへ送信（タイムアウト付き）
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 90000); // 90秒タイムアウト

        let response;
        try {
            response = await fetch(CONFIG.workerUrl, {
                method: 'POST',
                body: formData,
                signal: controller.signal
            });
        } catch (fetchError) {
            clearTimeout(timeoutId);
            if (fetchError.name === 'AbortError') {
                throw new Error('通信がタイムアウトしました。電波の良い場所で再度お試しください。');
            }
            throw new Error('ネットワークに接続できませんでした。インターネット接続を確認して再度お試しください。');
        }
        clearTimeout(timeoutId);

        if (!response.ok) {
            throw new Error('サーバーとの通信に失敗しました。しばらくしてから再度お試しください。');
        }

        let result;
        try {
            result = await response.json();
        } catch (parseError) {
            throw new Error('サーバーからの応答が正しく受信できませんでした。再度お試しください。');
        }

        if (result.success) {
            // 完了モーダル表示（画像が登録できていない場合は案内を添える）
            showCompleteModal(result, imageUploadError);
        } else {
            // ワークショップの時間帯が先に埋まっていた。「受付終了」にして、別の時間帯を選び直してもらう
            if (result.workshopSlotTaken) markWorkshopSlotTaken(result.workshopSlotTaken);
            throw new Error(result.error || '送信に失敗しました。再度お試しください。');
        }

    } catch (error) {
        console.error('Submit error:', error);
        const errorMessage = error.message || '予期しないエラーが発生しました。';
        alert('送信エラー:\n\n' + errorMessage + '\n\n解決しない場合は、公式LINEまでお問い合わせください。');
    } finally {
        document.getElementById('loadingOverlay').classList.remove('visible');
        document.getElementById('submitBtn').disabled = false;
    }
}

/**
 * 完了モーダルを表示する。
 * 画像が登録できていない場合（result.imageStatus !== 'ok'）は、
 * 出展名を添えて公式LINEへ画像を送っていただくよう案内する。
 */
function showCompleteModal(result, clientImageError) {
    const modal = document.getElementById('completeModal');
    const warning = document.getElementById('imageMissingWarning');

    // キャンセル待ちで受け付けたか。フォームを開いたあとに満枠になった場合もあるので、サーバーの判定を優先する
    const waitlist = typeof result.waitlist === 'boolean' ? result.waitlist : isWaitlistBooth();
    document.getElementById('completeTitle').textContent = waitlist
        ? 'キャンセル待ちで受け付けました'
        : 'お申し込みありがとうございます！';
    document.getElementById('completeWaitlistNotice').classList.toggle('hidden', !waitlist);
    // 振込が必要な方にだけ「振込後の連絡は不要」を出す（キャンセル待ちは振込自体が不要）
    document.getElementById('completeNoContactNotice')?.classList.toggle('hidden', waitlist);

    // サーバーの判定を優先する（ブラウザ側が失敗してもWorker側の変換で救えている場合があるため）。
    // 古いGASデプロイで imageStatus が返らない場合のみ、ブラウザ側の結果で判断する。
    const imageMissing = result.imageStatus
        ? result.imageStatus !== 'ok'
        : !!clientImageError;

    if (warning) {
        if (imageMissing) {
            const exhibitorName = joinSlideNameLines(normalizeSlideName(document.querySelector('[name="exhibitorName"]')?.value));
            const nameEl = document.getElementById('imageMissingExhibitorName');
            if (nameEl) nameEl.textContent = exhibitorName || '（ご記入の出展名）';

            const lineLink = document.getElementById('imageMissingLineLink');
            if (lineLink) lineLink.href = OFFICIAL_LINE_URL;

            warning.classList.remove('hidden');
        } else {
            warning.classList.add('hidden');
        }
    }

    // 登録できた場合も、その旨をはっきり伝える（無表示だと成否が分からないため）
    const okNotice = document.getElementById('imageOkNotice');
    if (okNotice) okNotice.classList.toggle('hidden', imageMissing);

    modal.classList.remove('hidden');
}

// ========================================
// 電源オプション変更時の価格再計算
// ========================================
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('input[name="usePower"]').forEach(radio => {
        radio.addEventListener('change', calculatePrice);
    });
});

// ========================================
// 電話番号・郵便番号（先頭0が消えないようにする）
// ========================================

/**
 * 電話番号の表記をそろえる（全角→半角、区切りはハイフン、空白・括弧は除去）。
 * 「9012345678」のように先頭0が欠けた番号は0を補う。
 * 数字だけで送るとスプレッドシート側で数値として扱われ、先頭0が落ちるため、
 * 保存・自動返信で元の番号が残るようにここでそろえておく。
 */
function normalizePhoneNumber(raw) {
    const text = String(raw || '')
        .trim()
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/[‐‑‒–—―ー－]/g, '-')
        .replace(/[^0-9+-]/g, ''); // 国番号付き（+81…）はそのまま残す

    const digits = text.replace(/-/g, '');
    if (/^[1-9][0-9]{8,9}$/.test(digits)) return '0' + text;

    return text;
}

/**
 * 郵便番号を「123-4567」の形にそろえる（全角→半角、〒や空白は除去）。
 * 「0120123」のように数字だけで送るとスプレッドシート側で数値として扱われ、
 * 先頭0が落ちるため、6桁になっていれば0を補ってハイフン入りに戻す。
 */
function normalizePostalCode(raw) {
    const text = String(raw || '')
        .trim()
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/[‐‑‒–—―ー－]/g, '-')
        .replace(/[\s〒]/g, '');

    let digits = text.replace(/-/g, '');
    if (!/^[0-9]+$/.test(digits)) return text;

    if (digits.length === 6) digits = '0' + digits;
    if (digits.length === 7) return digits.slice(0, 3) + '-' + digits.slice(3);

    return text;
}

function initPhoneNumberInput() {
    const input = document.querySelector('input[name="phoneNumber"]');
    if (!input) return;

    // 入力中は触らない（打っている途中で0を足すと邪魔になる）。入力欄を離れたときにそろえる
    input.addEventListener('blur', () => {
        input.value = normalizePhoneNumber(input.value);
    });
}

// ========================================
// 郵便番号から住所自動入力
// ========================================
function initPostalCodeSearch() {
    const postalCodeInput = document.getElementById('postalCode');

    if (postalCodeInput) {
        // ハイフン自動挿入
        postalCodeInput.addEventListener('input', (e) => {
            // 全角数字は半角に直してから扱う（そのまま除去すると入力が消えてしまう）
            let value = e.target.value
                .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
                .replace(/[^0-9]/g, '');
            if (value.length > 3) {
                value = value.slice(0, 3) + '-' + value.slice(3, 7);
            }
            e.target.value = value;

            // エラーメッセージをクリア
            document.getElementById('postalCodeError').classList.add('hidden');

            // 7桁入力で自動検索
            if (value.replace('-', '').length === 7) {
                searchAddress();
            }
        });
    }
}

async function searchAddress() {
    const postalCodeInput = document.getElementById('postalCode');
    const addressInput = document.getElementById('addressInput');
    const searchBtn = document.getElementById('searchAddressBtn');
    const errorEl = document.getElementById('postalCodeError');

    // 郵便番号を取得（ハイフンを除去）
    const postalCode = postalCodeInput.value.replace(/[^0-9]/g, '');

    if (postalCode.length !== 7) {
        errorEl.textContent = '郵便番号は7桁で入力してください';
        errorEl.classList.remove('hidden');
        return;
    }

    // ローディング状態
    searchBtn.classList.add('loading');
    searchBtn.textContent = '検索中...';
    errorEl.classList.add('hidden');

    try {
        // ZipCloud API を使用（無料・登録不要）
        const response = await fetch(`https://zipcloud.ibsnet.co.jp/api/search?zipcode=${postalCode}`);
        const data = await response.json();

        if (data.status === 200 && data.results && data.results.length > 0) {
            const result = data.results[0];
            const address = result.address1 + result.address2 + result.address3;
            addressInput.value = address;
            addressInput.focus();

            // 成功フィードバック
            searchBtn.textContent = '✓ 反映済み';
            setTimeout(() => {
                searchBtn.textContent = '住所検索';
            }, 2000);
        } else {
            errorEl.textContent = '郵便番号が見つかりません';
            errorEl.classList.remove('hidden');
            searchBtn.textContent = '住所検索';
        }
    } catch (error) {
        console.error('Address search error:', error);
        errorEl.textContent = '検索に失敗しました。もう一度お試しください';
        errorEl.classList.remove('hidden');
        searchBtn.textContent = '住所検索';
    } finally {
        searchBtn.classList.remove('loading');
    }
}

// ========================================
// メールアドレス確認リアルタイムチェック
// ========================================
function initEmailConfirmation() {
    const emailInput = document.getElementById('emailInput');
    const emailConfirmInput = document.getElementById('emailConfirmInput');
    const errorEl = document.getElementById('emailMatchError');

    if (!emailInput || !emailConfirmInput) return;

    const checkMatch = () => {
        const email = emailInput.value;
        const confirmEmail = emailConfirmInput.value;

        if (confirmEmail === '') {
            errorEl.classList.add('hidden');
            emailConfirmInput.classList.remove('border-red-500', 'border-green-500');
            return;
        }

        if (email === confirmEmail) {
            errorEl.classList.add('hidden');
            emailConfirmInput.classList.remove('border-red-500');
            emailConfirmInput.classList.add('border-green-500');
        } else {
            errorEl.classList.remove('hidden');
            emailConfirmInput.classList.add('border-red-500');
            emailConfirmInput.classList.remove('border-green-500');
        }
    };

    emailInput.addEventListener('input', checkMatch);
    emailConfirmInput.addEventListener('input', checkMatch);
}

// ========================================
// ファイルサイズ即時チェック
// ========================================
function initFileSizeCheck() {
    const photoInput = document.getElementById('profileImage');
    if (!photoInput) return;

    photoInput.addEventListener('change', (e) => {
        const file = e.target.files[0];

        // 新しく選び直したので、前回の結果はリセットする
        clearPhotoFallback();
        hidePhotoReady();
        compressedPhoto = null;
        if (!file) return;

        // HEIC/HEIFチェック
        const fileName = file.name.toLowerCase();
        if (fileName.endsWith('.heic') || fileName.endsWith('.heif')) {
            e.target.value = '';
            setPhotoFallback(
                'HEIC/HEIF形式のため取り込めませんでした',
                'HEIC形式の画像はこのフォームでは取り込めませんでした。\n\n' +
                'JPGまたはPNGの画像を選び直していただくか、\n' +
                'このまま申し込みを進めて、写真だけ後から公式LINEへお送りいただくこともできます。'
            );
            return;
        }

        // 選択直後に圧縮まで済ませ、圧縮後のサイズで上限を判定する。
        // 送信時の待ち時間も減らせる。
        photoProcessing = prepareSelectedPhoto(file, e.target);
    });
}

/**
 * 選択された画像を圧縮し、圧縮後のサイズで上限判定を行う。
 *
 * 原本のサイズで弾くと、縮小すれば余裕で収まる写真まで申込できなくなる。
 * 判定は実際に送信するデータ（圧縮後）に対して行う。
 */
async function prepareSelectedPhoto(file, inputEl) {
    // デコード自体を試さない安全弁。これを超える画像はブラウザがメモリ不足で固まりやすい。
    if (file.size > MAX_DECODE_SIZE) {
        inputEl.value = '';
        setPhotoFallback(
            `ファイルが大きすぎます（${formatMB(file.size)}MB）`,
            `画像のサイズが大きすぎるため取り込めませんでした（${formatMB(file.size)}MB）。\n\n` +
            '小さい画像を選び直していただくか、\n' +
            'このまま申し込みを進めて、写真だけ後から公式LINEへお送りいただくこともできます。'
        );
        return;
    }

    showPhotoProcessing(true);
    try {
        const result = await convertFileToBase64(file);

        // 圧縮しても上限を超える場合のみ断念する
        if (result.bytes > MAX_UPLOAD_SIZE) {
            inputEl.value = '';
            setPhotoFallback(
                `圧縮後も上限超過（${formatMB(result.bytes)}MB）`,
                `画像を縮小しましたが、まだサイズが大きすぎます（${formatMB(result.bytes)}MB）。\n\n` +
                '別の画像を選び直していただくか、\n' +
                'このまま申し込みを進めて、写真だけ後から公式LINEへお送りいただくこともできます。'
            );
            return;
        }

        compressedPhoto = result;
        // 実際に送信される画像そのものを見せる。
        // 「準備しています…」が消えるだけだと、登録できたのか分からないため。
        showPhotoReady(result, file.size);
    } catch (imageError) {
        console.error('Image processing error:', imageError);
        // 原本は input に残しておく（送信時にWorker側の変換へフォールバックできる）
        setPhotoFallback(
            `ブラウザでの画像変換に失敗: ${imageError.message || '不明なエラー'}`,
            '画像を読み込めませんでした。\n\n' +
            '別の画像を選び直していただくか、\n' +
            'このまま申し込みを進めて、写真だけ後から公式LINEへお送りいただくこともできます。'
        );
    } finally {
        showPhotoProcessing(false);
    }
}

function formatMB(bytes) {
    return (bytes / 1024 / 1024).toFixed(2);
}

// 圧縮中の表示（数秒かかる端末があるため、無反応に見えないようにする）
function showPhotoProcessing(processing) {
    const el = document.getElementById('photoProcessingNotice');
    if (el) el.classList.toggle('hidden', !processing);
}

/**
 * 取り込めた写真を、送信される状態そのままでプレビュー表示する。
 * 申込者が「どの写真が登録されるのか」を送信前に確認できるようにする。
 */
function showPhotoReady(result, originalBytes) {
    const notice = document.getElementById('photoReadyNotice');
    if (!notice) return;

    const preview = document.getElementById('photoReadyPreview');
    if (preview) preview.src = `data:${result.mimeType};base64,${result.base64}`;

    const detail = document.getElementById('photoReadyDetail');
    if (detail) {
        // 縮小が効いた場合だけ、その旨も伝える（「勝手に画質が変わった」と驚かせないため）
        detail.textContent = originalBytes > result.bytes * 1.2
            ? `大きい写真のため自動で縮小しました（${formatKB(result.bytes)}）`
            : `送信サイズ: ${formatKB(result.bytes)}`;
    }

    notice.classList.remove('hidden');
    refreshLiveSlidePreview();
}

function hidePhotoReady() {
    const notice = document.getElementById('photoReadyNotice');
    if (notice) notice.classList.add('hidden');
}

function formatKB(bytes) {
    return bytes >= 1024 * 1024
        ? `${formatMB(bytes)}MB`
        : `${Math.round(bytes / 1024)}KB`;
}

/**
 * 画像を取り込めなかったことを記録し、写真なしでも申込を進められる状態にする。
 * 画面上にも案内を出し、「送信ボタンを押しても何も起きない」状態を作らない。
 */
function setPhotoFallback(reason, alertMessage) {
    photoFallbackReason = reason;
    hidePhotoReady();

    const photoInput = document.getElementById('profileImage');
    if (photoInput) {
        photoInput.required = false;
    }

    const notice = document.getElementById('photoFallbackNotice');
    if (notice) {
        const reasonEl = document.getElementById('photoFallbackReason');
        if (reasonEl) reasonEl.textContent = reason;
        notice.classList.remove('hidden');
    }

    const requiredTag = document.getElementById('photoRequiredTag');
    if (requiredTag) requiredTag.style.display = 'none';

    if (alertMessage) alert(alertMessage);
}

// 画像を選び直せたときに案内を引っ込める
function clearPhotoFallback() {
    if (!photoFallbackReason) return;
    photoFallbackReason = '';

    const photoInput = document.getElementById('profileImage');
    if (photoInput && !photoInput.disabled) {
        photoInput.required = true;
    }

    const notice = document.getElementById('photoFallbackNotice');
    if (notice) notice.classList.add('hidden');

    const requiredTag = document.getElementById('photoRequiredTag');
    if (requiredTag && !document.getElementById('usePreviousPhoto')?.checked) {
        requiredTag.style.display = 'inline';
    }
}

// ========================================
// リピーター検索機能
// ========================================
function initRepeaterSearch() {
    const toggleBtn = document.getElementById('toggleRepeaterSearchBtn');
    const searchArea = document.getElementById('repeaterSearchArea');
    const sendAuthBtn = document.getElementById('sendAuthCodeBtn');
    const verifyBtn = document.getElementById('verifyAuthCodeBtn');
    const authCodeArea = document.getElementById('authCodeArea');

    if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
            searchArea.classList.toggle('hidden');
        });
    }

    // 認証コード送信
    if (sendAuthBtn) {
        sendAuthBtn.addEventListener('click', async () => {
            const name = document.getElementById('repeaterName').value;
            const email = document.getElementById('repeaterEmail').value;
            const statusEl = document.getElementById('repeaterSearchStatus');

            if (!name || !email) {
                statusEl.textContent = '❌ お名前とメールアドレスを入力してください';
                statusEl.className = 'mt-2 text-sm font-medium text-red-600';
                return;
            }

            statusEl.textContent = '📧 認証コードを送信中...';
            statusEl.className = 'mt-2 text-sm font-medium text-blue-600';
            sendAuthBtn.disabled = true;

            try {
                // GAS APIを呼び出す
                const url = new URL(`${CONFIG.workerUrl}/api/repeater`);
                url.searchParams.append('action', 'send_auth_code');
                url.searchParams.append('name', name);
                url.searchParams.append('email', email);

                const response = await fetch(url);
                const result = await response.json();

                if (result.success) {
                    statusEl.textContent = '✅ メールに認証コードを送信しました。入力して「認証して呼出」を押してください。';
                    statusEl.className = 'mt-2 text-sm font-medium text-green-600';
                    authCodeArea.classList.remove('hidden');
                    sendAuthBtn.classList.add('hidden'); // 送信ボタンは隠す
                } else {
                    statusEl.textContent = `⚠️ ${result.error || '該当するデータが見つかりませんでした'}`;
                    statusEl.className = 'mt-2 text-sm font-medium text-amber-600';
                    sendAuthBtn.disabled = false;
                }
            } catch (error) {
                console.error('Send auth code error:', error);
                statusEl.textContent = '❌ エラーが発生しました。通信環境を確認してください。';
                statusEl.className = 'mt-2 text-sm font-medium text-red-600';
                sendAuthBtn.disabled = false;
            }
        });
    }

    // 認証コード検証・データ取得
    if (verifyBtn) {
        verifyBtn.addEventListener('click', async () => {
            const name = document.getElementById('repeaterName').value;
            const email = document.getElementById('repeaterEmail').value;
            const codeInput = document.getElementById('repeaterAuthCode');
            // 全角数字・空白・記号が混ざっていても認証できるように正規化する
            const code = normalizeAuthCode(codeInput.value);
            codeInput.value = code; // 実際に送信される値を画面にも反映
            const statusEl = document.getElementById('repeaterSearchStatus');

            if (code.length !== 4) {
                statusEl.textContent = '❌ 4桁の認証コードを入力してください';
                statusEl.className = 'mt-2 text-sm font-medium text-red-600';
                return;
            }

            statusEl.textContent = '🔍 認証中...';
            statusEl.className = 'mt-2 text-sm font-medium text-blue-600';
            verifyBtn.disabled = true;

            try {
                const url = new URL(`${CONFIG.workerUrl}/api/repeater`);
                url.searchParams.append('action', 'verify_auth_code');
                url.searchParams.append('name', name);
                url.searchParams.append('email', email);
                url.searchParams.append('code', code);

                const response = await fetch(url);
                const result = await response.json();

                if (result.success) {
                    // 結果がある場合は必ずモーダルで選択させる
                    const dataList = result.list || [result.data]; // result.data is fallback if verification returns single record mixed in root
                    // verify_auth_code API returns { success: true, list: [...] } or { success: true, found: true, list: [...] }

                    console.log('Repeater data found:', dataList);

                    if (dataList.length === 1) {
                        statusEl.textContent = '🔍 認証成功！データが見つかりました。';
                    } else {
                        statusEl.textContent = '🔍 認証成功！複数の履歴が見つかりました。';
                    }
                    statusEl.className = 'mt-2 text-sm font-medium text-blue-600';

                    // モーダル表示
                    if (dataList && dataList.length > 0) {
                        showRepeaterSelectionModal(dataList, statusEl, searchArea);
                    } else {
                        // 万が一 list が空だった場合 (API上はありえないはずだが)
                        statusEl.textContent = '⚠️ 認証は成功しましたが、データが見つかりませんでした。';
                        statusEl.className = 'mt-2 text-sm font-medium text-amber-600';
                    }

                } else {
                    statusEl.textContent = `❌ ${result.error || '認証に失敗しました'}`;
                    statusEl.className = 'mt-2 text-sm font-medium text-red-600';
                }
            } catch (error) {
                console.error('Verify auth code error:', error);
                statusEl.textContent = '❌ エラーが発生しました。通信環境を確認してください。';
                statusEl.className = 'mt-2 text-sm font-medium text-red-600';
            } finally {
                // 成功・キャンセル後も必ず再認証できるようにボタンを復帰させる
                verifyBtn.disabled = false;
            }
        });
    }
}

// 認証コードの正規化（全角数字→半角、数字以外は除去）
function normalizeAuthCode(raw) {
    return String(raw || '')
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/[^0-9]/g, '');
}

// リピーター選択モーダル表示
function showRepeaterSelectionModal(list, statusEl, searchArea) {
    const modal = document.getElementById('repeaterSelectModal');
    const listContainer = document.getElementById('repeaterList');
    const closeBtn = document.getElementById('closeRepeaterModalBtn');

    if (!modal || !listContainer) return;

    listContainer.innerHTML = ''; // クリア

    list.forEach((data, index) => {
        const item = document.createElement('div');
        item.className = 'border border-gray-200 rounded-lg p-4 hover:bg-orange-50 transition-colors cursor-pointer flex justify-between items-center';
        item.innerHTML = `
            <div>
                <p class="font-bold text-gray-800">${data.eventName || '開催回不明'}</p>
                <p class="text-sm text-gray-500">${data.submittedAt || '日時不明'} 申込</p>
                <p class="text-sm text-gray-600 mt-1">出展名: ${escapeHtml(data.exhibitorName || '')}</p>
            </div>
            <button type="button" class="bg-orange-500 text-white px-4 py-2 rounded-lg text-sm font-bold hover:bg-orange-600">
                選択
            </button>
        `;

        // 選択時の動作
        item.addEventListener('click', () => {
            fillFormWithData(data);
            modal.classList.add('hidden');

            // ステータス更新
            if (statusEl) {
                statusEl.textContent = '✅ データを選択しました！自動入力しました。';
                statusEl.className = 'mt-2 text-sm font-medium text-green-600';
            }

            // 検索エリアを閉じる
            if (searchArea) {
                setTimeout(() => {
                    searchArea.classList.add('hidden');
                }, 1500);
            }
        });

        listContainer.appendChild(item);
    });

    // キャンセルボタン
    if (closeBtn) {
        closeBtn.onclick = () => {
            modal.classList.add('hidden');
            if (statusEl) {
                statusEl.textContent = '⚠️ 選択がキャンセルされました。';
                statusEl.className = 'mt-2 text-sm font-medium text-amber-600';
            }
        };
    }

    modal.classList.remove('hidden');
}


// 取得したデータでフォームを埋める
function fillFormWithData(data) {
    console.log('Filling form with:', data);

    // 基本情報
    if (data.name) document.getElementById('nameInput').value = data.name;
    if (data.furigana) document.querySelector('input[name="furigana"]').value = data.furigana;
    if (data.address) document.getElementById('addressInput').value = data.address;
    if (data.email) {
        document.getElementById('emailInput').value = data.email;
        document.getElementById('emailConfirmInput').value = data.email;
    }
    // 電話番号（新規追加項目）
    if (data.phone) document.querySelector('input[name="phoneNumber"]').value = normalizePhoneNumber(data.phone);
    // 郵便番号（新規追加項目）
    if (data.postalCode) document.getElementById('postalCode').value = normalizePostalCode(data.postalCode);

    // 出展内容
    // 前回、改行位置を指定していればその表記で戻す
    if (data.exhibitorNameSlide || data.exhibitorName) {
        document.querySelector('[name="exhibitorName"]').value = data.exhibitorNameSlide || data.exhibitorName;
    }

    // 出展カテゴリの復元
    if (data.category) {
        document.getElementById('categoryInput').value = data.category;
        selectedCategory = data.category;  // グローバル変数も更新（バリデーション用）
        // カテゴリボタンの選択状態を更新
        const categoryButtons = document.querySelectorAll('#categoryButtons button');
        categoryButtons.forEach(btn => {
            if (btn.textContent.includes(data.category) ||
                btn.dataset.category === data.category) {
                btn.classList.add('selected', 'bg-orange-500', 'text-white');
                btn.classList.remove('bg-gray-100');
            }
        });
    }

    if (data.menuName) document.querySelector('textarea[name="menuName"]').value = data.menuName;
    if (data.selfIntro) document.querySelector('textarea[name="selfIntro"]').value = data.selfIntro;
    if (data.shortPR) document.querySelector('input[name="shortPR"]').value = data.shortPR;

    // 得意ジャンルの復元
    if (data.specialtyGenres) {
        const genres = data.specialtyGenres.split(/[、,，]/).map(s => s.trim()).filter(Boolean);
        document.querySelectorAll('input[name="specialtyGenre"]').forEach(cb => {
            cb.checked = genres.includes(cb.value);
        });
        updateSpecialtyGenresInput();
    }

    // 事前予約の復元
    if (data.advanceReservation) {
        const radio = document.querySelector(`input[name="advanceReservation"][value="${data.advanceReservation}"]`);
        if (radio) radio.checked = true;
    }

    // 写真再利用（GASは photoUrl で返すので両方対応）
    const imageUrl = data.profileImageUrl || data.photoUrl;
    if (imageUrl) {
        const reuseOption = document.getElementById('reusePhotoOption');
        const prevImg = document.getElementById('prevPhotoImg');
        const hiddenUrl = document.getElementById('profileImageUrl');

        if (reuseOption && prevImg && hiddenUrl) {
            reuseOption.classList.remove('hidden');
            document.getElementById('prevPhotoUnavailable')?.classList.add('hidden');

            // Google DriveのURLを表示可能な形式に変換
            // 形式: https://lh3.googleusercontent.com/d/FILE_ID
            let displayUrl = imageUrl;
            console.log('Original Profile Image URL:', displayUrl); // デバッグ用

            // ID抽出（/d/ID または id=ID）
            const fileIdMatch = displayUrl.match(/(?:\/d\/|id=)([\w-]+)/);
            if (fileIdMatch && fileIdMatch[1]) {
                const fileId = fileIdMatch[1];
                displayUrl = `https://lh3.googleusercontent.com/d/${fileId}`;
                console.log('Converted Preview URL:', displayUrl); // デバッグ用
            }

            prevImg.onerror = disablePreviousPhoto;
            prevImg.src = displayUrl;
            hiddenUrl.value = imageUrl; // 元のURLを保持
        }
    }

    // SNSリンク統合
    // 既存の入力欄をクリア
    const container = document.getElementById('snsLinksContainer');
    container.innerHTML = '';
    snsLinkCount = 0;

    // 過去データのSNS各項目をチェックして追加
    const snsData = data.sns || data.snsLinks;
    const snsList = [];
    if (snsData) {
        if (Array.isArray(snsData)) {
            // 新形式: [{type, url}, ...] 配列
            snsData.forEach(item => { if (item.url) snsList.push(item.url); });
        } else {
            // 旧形式: {hp, blog, fb, insta, line, other} オブジェクト（後方互換）
            if (snsData.hp) snsList.push(snsData.hp);
            if (snsData.blog) snsList.push(snsData.blog);
            if (snsData.fb) snsList.push(snsData.fb);
            if (snsData.insta) snsList.push(snsData.insta);
            if (snsData.insta2) snsList.push(snsData.insta2);
            if (snsData.line) snsList.push(snsData.line);
            if (snsData.other) snsList.push(snsData.other);
        }
    }

    if (snsList.length > 0) {
        snsList.forEach(url => {
            if (url && url.trim() !== '') {
                addSnsLinkInput(url);
            }
        });
    } else {
        // 空でも1つ作っておく
        addSnsLinkInput();
    }

    // 文字数カウント更新
    document.querySelectorAll('textarea, input[type="text"]').forEach(input => {
        input.dispatchEvent(new Event('input'));
    });
}

// 前回の写真を読み込めない（削除された・共有が制限された）ときは、引き継がずに選び直していただく。
// 開けないURLのまま申し込まれると、カタログやSNS用の画像に写真を入れられないため
function disablePreviousPhoto() {
    document.getElementById('reusePhotoOption').classList.add('hidden');
    document.getElementById('prevPhotoUnavailable')?.classList.remove('hidden');
    document.getElementById('profileImageUrl').value = '';

    const checkbox = document.getElementById('usePreviousPhoto');
    if (checkbox.checked) {
        checkbox.checked = false;
        togglePhotoUpload();
    }
}

// 写真再利用トグル
function togglePhotoUpload() {
    const checkbox = document.getElementById('usePreviousPhoto');
    const fileInput = document.getElementById('profileImage');
    const preview = document.getElementById('previousPhotoPreview');
    const requiredTag = document.getElementById('photoRequiredTag');
    const hiddenUrl = document.getElementById('profileImageUrl');

    if (checkbox.checked) {
        // 前回写真を使用（前回画像があるので、取り込み失敗の案内は不要）
        clearPhotoFallback();
        hidePhotoReady();
        compressedPhoto = null;
        fileInput.disabled = true;
        fileInput.required = false;
        fileInput.value = ''; // ファイル選択解除
        preview.classList.remove('hidden');
        requiredTag.style.display = 'none';

        // 隠しフィールドにURLがセットされているはず
        if (!hiddenUrl.value && document.getElementById('prevPhotoImg').src) {
            hiddenUrl.value = document.getElementById('prevPhotoImg').src;
        }
    } else {
        // 新規アップロード
        fileInput.disabled = false;
        // 取り込みに失敗している最中は必須に戻さない（申込ごと止めないため）
        fileInput.required = !photoFallbackReason;
        preview.classList.add('hidden');
        requiredTag.style.display = photoFallbackReason ? 'none' : 'inline';
        // URLはクリアしなくてよい（送信時にcheckboxを見て判定するなら）
    }
}

// ========================================
// ユーティリティ
// ========================================
function convertFileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');

                    if (!ctx) {
                        reject(new Error('Canvas の初期化に失敗しました'));
                        return;
                    }

                    // 最大サイズ設定 (1200px - Android端末のメモリ対策で縮小)
                    const MAX_SIZE = 1200;
                    let width = img.width;
                    let height = img.height;

                    if (width > height) {
                        if (width > MAX_SIZE) {
                            height *= MAX_SIZE / width;
                            width = MAX_SIZE;
                        }
                    } else {
                        if (height > MAX_SIZE) {
                            width *= MAX_SIZE / height;
                            height = MAX_SIZE;
                        }
                    }

                    // 整数に丸める（Canvas は小数を受け付けない場合がある）
                    width = Math.round(width);
                    height = Math.round(height);

                    canvas.width = width;
                    canvas.height = height;
                    ctx.drawImage(img, 0, 0, width, height);

                    // JPEG形式、品質0.8で圧縮してBase64取得
                    // 元がPNGでもJPEG変換して容量削減
                    const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.8);

                    const base64Only = compressedDataUrl.split(',')[1];

                    if (!base64Only) {
                        reject(new Error('画像の変換結果が空です'));
                        return;
                    }

                    // Base64は元データの約4/3の長さになる。上限判定に使う実バイト数を求める。
                    const padding = (base64Only.endsWith('==') ? 2 : base64Only.endsWith('=') ? 1 : 0);
                    const bytes = Math.floor(base64Only.length * 3 / 4) - padding;

                    console.log(`Image compressed: ${width}x${height}, Quality: 0.8, Size: ${Math.round(bytes / 1024)}KB`);

                    resolve({
                        base64: base64Only,
                        mimeType: 'image/jpeg',
                        name: file.name.replace(/\.[^/.]+$/, "") + ".jpg", // 拡張子をjpgに変更
                        bytes: bytes
                    });
                } catch (canvasError) {
                    console.error('Canvas processing error:', canvasError);
                    reject(new Error('画像の圧縮処理に失敗しました: ' + (canvasError.message || '不明なエラー')));
                }
            };
            img.onerror = () => reject(new Error('画像の読み込みに失敗しました。ファイルが破損している可能性があります。'));
        };
        reader.onerror = () => reject(new Error('画像ファイルの読み取りに失敗しました。'));
    });
}

// ========================================
// LINE連携による前回内容の呼び出し
// ========================================
/**
 * LINE連携できた人について、LINEユーザーIDに紐づく過去の申込を探す。
 *
 * 本人確認はサーバー側でLIFFのアクセストークンを検証して行う（userIdは送らない）。
 * 見つからない・確認できない場合は、従来のメール認証での呼び出しへ案内する。
 * LINEユーザーIDを記録し始める前の申込は、こちらでは見つからない。
 */
async function checkLineRepeater() {
    const area = document.getElementById('lineRepeaterArea');
    const message = document.getElementById('lineRepeaterMessage');
    const button = document.getElementById('lineRepeaterBtn');
    if (!area || !message || !button) return;

    let accessToken = '';
    try {
        accessToken = liff.getAccessToken() || '';
    } catch (e) {
        console.warn('LIFF access token unavailable:', e);
    }
    if (!accessToken) return;

    area.classList.remove('hidden');
    button.classList.add('hidden');
    message.textContent = '🔍 LINEの登録情報から、前回のお申し込みを確認しています...';

    const showFallback = (lead) => {
        button.classList.add('hidden');
        message.innerHTML = `${escapeHtml(lead)}<br>
            以前お申し込みされた方は、下の「前回内容を呼び出す」からメール認証で呼び出せます。`;
    };

    try {
        const response = await fetch(`${CONFIG.workerUrl}/api/repeater/line`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken })
        });
        const result = await response.json();

        if (!result.success) {
            showFallback('LINEでの確認ができませんでした。');
            return;
        }
        if (!result.found || !Array.isArray(result.list) || result.list.length === 0) {
            showFallback('LINEに紐づく前回のお申し込みは見つかりませんでした。');
            return;
        }

        const count = result.list.length;
        message.innerHTML = `✅ LINEに紐づく前回のお申し込みが見つかりました${count > 1 ? `（${count}件）` : ''}。<br>
            ボタンを押すと、前回の内容を自動入力できます（メール認証は不要です）。`;
        button.classList.remove('hidden');
        button.onclick = () => {
            showRepeaterSelectionModal(result.list, document.getElementById('repeaterSearchStatus'), null);
        };
    } catch (error) {
        console.error('LINE repeater search error:', error);
        showFallback('LINEでの確認ができませんでした。');
    }
}

// ========================================
// 申込内容の最終確認
// ========================================
async function openConfirmModal() {
    // 写真の圧縮が終わる前に確認画面を出すと、写真の欄が空に見えるため待つ
    if (photoProcessing) {
        try { await photoProcessing; } catch (e) { /* 失敗時の表示は setPhotoFallback 側で出る */ }
    }

    const body = document.getElementById('confirmBody');
    body.innerHTML = buildConfirmHtml();

    // キャンセル待ちであることを、押すボタンの文言でも分かるようにする
    document.getElementById('confirmSubmitBtn').textContent = isWaitlistBooth()
        ? 'この内容でキャンセル待ちに申し込む'
        : 'この内容で申し込む';

    const modal = document.getElementById('confirmModal');
    modal.classList.remove('hidden');
    document.body.classList.add('modal-open');
    body.scrollTop = 0;

    // スライドは画面に出してから描画する（幅が決まらないと縮尺を計算できない）
    const slideResult = await renderSlidePreview(document.getElementById('confirmSlidePreview'));
    const slideWarning = document.getElementById('confirmSlideWarning');
    if (slideWarning && slideResult && slideResult.overflow) {
        slideWarning.classList.remove('hidden');
    }
}

function closeConfirmModal() {
    document.getElementById('confirmModal').classList.add('hidden');
    document.body.classList.remove('modal-open');
}

/**
 * 確認画面の中身を組み立てる。値はすべて escapeHtml を通す。
 */
function buildConfirmHtml() {
    const form = document.getElementById('applicationForm');
    const val = (name) => (form.querySelector(`[name="${name}"]`)?.value || '').trim();
    const radio = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value || '';

    const row = (label, value, opts = {}) => {
        const text = value === '' || value === null || value === undefined ? '（未入力）' : String(value);
        const cls = opts.pre ? 'confirm-value confirm-pre' : 'confirm-value';
        return `<div class="confirm-row"><dt>${escapeHtml(label)}</dt><dd class="${cls}">${opts.html ? value : escapeHtml(text)}</dd></div>`;
    };
    const group = (title, rows) => `
        <section class="confirm-group">
            <h3>${escapeHtml(title)}</h3>
            <dl>${rows.join('')}</dl>
        </section>`;

    // --- 注意事項（送信は止めないが、必ず目に入る位置に出す） ---
    const waitlist = isWaitlistBooth();
    const warnings = [];
    if (waitlist) {
        warnings.push('お選びのブースは満枠のため、キャンセル待ちとしてのお申し込みになります。出展は確定しておらず、現時点でのお支払いはありません。空きが出た場合に、事務局からご連絡いたします。');
    }
    if (document.getElementById('sessionWarning')?.classList.contains('visible')) {
        warnings.push('選択されたブースでは「占い・スピリチュアル」「ボディケア・美容」のセッションを行うことができません。物販・飲食のみの出展となります。');
    }
    if (liffState.status !== 'linked') {
        warnings.push('LINE情報を取得できていません。このまま申し込むと、当日のご案内をLINEでお送りできません。公式LINEのリッチメニューから開き直すことをおすすめします。');
    }
    const usePrevious = document.getElementById('usePreviousPhoto')?.checked;
    if (!usePrevious && !compressedPhoto && photoFallbackReason) {
        warnings.push('プロフィール写真が登録されていません。お申し込み後、公式LINEへ出展名を添えてお送りください。');
    }
    const warningHtml = warnings.map(w => `<div class="confirm-warning">⚠️ ${escapeHtml(w)}</div>`).join('');

    // --- 写真 ---
    let photoHtml;
    if (usePrevious) {
        const src = document.getElementById('prevPhotoImg')?.src || '';
        photoHtml = `${src ? `<img src="${escapeHtml(src)}" alt="" class="confirm-photo">` : ''}<span>前回の写真を使用</span>`;
    } else if (compressedPhoto) {
        photoHtml = `<img src="data:${compressedPhoto.mimeType};base64,${compressedPhoto.base64}" alt="" class="confirm-photo">`;
    } else if (form.querySelector('[name="profileImage"]').files?.length) {
        photoHtml = escapeHtml(form.querySelector('[name="profileImage"]').files[0].name);
    } else {
        photoHtml = '<span class="text-red-600 font-bold">未登録（後から公式LINEへお送りください）</span>';
    }

    // --- SNS ---
    const snsItems = [];
    document.querySelectorAll('.sns-input').forEach(input => {
        if (!input.value) return;
        const badge = document.querySelector(`.sns-badge[data-index="${input.dataset.index}"]`);
        snsItems.push(`<li><span class="confirm-sns-type">${escapeHtml(badge?.textContent || 'HP')}</span>${escapeHtml(input.value)}</li>`);
    });

    // --- オプション（選んだブースで選べるものだけ） ---
    const optionRows = [];
    const limits = selectedBooth?.limits || {};
    if (limits.allowPower) optionRows.push(row('コンセント使用', optionValues.power ? 'あり' : 'なし'));
    if (limits.maxChairs > 0) optionRows.push(row('椅子の追加', optionValues.chairs > 0 ? `${optionValues.chairs}脚` : 'なし'));
    if (limits.maxStaff > 0) optionRows.push(row('参加人数の追加', optionValues.staff > 0 ? `${optionValues.staff}名` : 'なし'));
    if (isWorkshopOffered()) {
        const workshopSlot = getSelectedWorkshopSlot();
        let workshopText = '利用しない';
        if (workshopSlot) {
            // キャンセル待ちは時間帯を押さえない（希望として承る）
            workshopText = waitlist
                ? `ご希望：${workshopSlot.label} ※時間帯は未確保です`
                : `${workshopSlot.label}（${getWorkshopSettings().price.toLocaleString()}円）`;
        }
        optionRows.push(row('ワークショップブース', workshopText));
    }
    if (optionRows.length === 0) optionRows.push(row('オプション', '選択されたブースでは追加オプションはありません'));

    const partyAttend = radio('partyAttend') || '欠席';
    const secondaryAttend = radio('secondaryPartyAttend') || '欠席';
    const prize = radio('stampRallyPrize') || 'ない';

    const fee = calculateConfirmFee();
    const feeRows = fee.lines.map(line => `
        <div class="confirm-fee-line"><span>${escapeHtml(line.label)}</span><span>${escapeHtml(formatYenDisplay(line.amount))}</span></div>`).join('');

    return `
        ${warningHtml}

        <section class="confirm-group">
            <h3>紹介スライドのプレビュー</h3>
            <p class="text-xs text-gray-600 mb-2">出展名とメニューは、このようにスライドへ転記されます。改行の位置や、枠に収まっているかをご確認ください。</p>
            <div id="confirmSlideWarning" class="confirm-warning hidden">⚠️ 出展名またはメニューがスライドの枠に収まっていません。「修正する」から文字数や改行位置を調整してください。</div>
            <div id="confirmSlidePreview"></div>
        </section>

        ${group('1. 基本情報', [
            row('お名前', val('name')),
            row('ふりがな', val('furigana')),
            row('電話番号', normalizePhoneNumber(val('phoneNumber'))),
            row('郵便番号', normalizePostalCode(val('postalCode'))),
            row('ご住所', val('address')),
            row('メールアドレス', val('email')),
        ])}

        ${group('2. 出展内容', [
            row('出展名', normalizeSlideName(val('exhibitorName')), { pre: true }),
            row('出展カテゴリ', selectedCategory || ''),
            row('取扱いジャンル', val('specialtyGenres') || 'なし'),
            row('出展ブース', `${selectedBooth?.name || ''}${waitlist ? '（キャンセル待ち）' : ''}`),
            ...(selectedBooth?.id?.startsWith('body_') ? [row('持ち込み物品', val('equipment'), { pre: true })] : []),
            row('出展メニュー', val('menuName'), { pre: true }),
            row('事前予約', radio('advanceReservation') === '可' ? '事前予約可' : '事前予約不可（当日受付のみ）'),
            row('自己紹介', val('selfIntro'), { pre: true }),
            row('一言PR', val('shortPR')),
            row('プロフィール画像', photoHtml, { html: true }),
            row('写真のSNS掲載', radio('photoPermission')),
        ])}

        ${group('3. SNSリンク', [
            row('SNS', snsItems.length ? `<ul class="confirm-sns">${snsItems.join('')}</ul>` : '（なし）', { html: true }),
        ])}

        ${group('4. オプション・備品', optionRows)}

        ${group('5. 企画・協会確認', [
            row('スタンプラリー景品', prize === 'ある' ? `ある（${val('prizeContent') || '内容未記入'}）` : 'ない'),
            row('協会会員', radio('isMember') === '1' ? 'はい' : 'いいえ'),
        ])}

        ${group('6. 懇親会・二次会', [
            row('懇親会', partyAttend === '出席' ? `出席（${optionValues.partyCount}名）` : '欠席'),
            row('二次会', secondaryAttend === '出席' ? `出席（${optionValues.secondaryPartyCount}名）※費用は現場徴収` : '欠席'),
        ])}

        ${group('7. その他', [
            row('質問・備考', val('notes') || 'なし', { pre: true }),
            row('LINE連携', liffState.status === 'linked' ? `連携済み（${liffState.displayName}）` : '未連携'),
        ])}

        ${waitlist ? `
        <section class="confirm-group">
            <h3>お支払いについて</h3>
            <p class="text-sm">キャンセル待ちでのお申し込みのため、<strong>現時点でのお支払い・お振り込みは不要です。</strong></p>
            <p class="text-xs text-gray-600 mt-1">繰り上げで出展が決まった場合に、改めてお支払いについてご案内します。</p>
        </section>` : `
        <section class="confirm-group">
            <h3>お支払い金額</h3>
            <div class="confirm-fee">
                ${feeRows}
                <div class="confirm-fee-total"><span>合計</span><span>${escapeHtml(formatYenDisplay(fee.total))}</span></div>
            </div>
            ${fee.memberNote ? `<p class="text-xs text-gray-600 mt-2">${escapeHtml(fee.memberNote)}</p>` : ''}
            <p class="text-xs text-gray-600 mt-1">お振込先は、お申し込み後の確認メールでご案内します。</p>
            <div class="no-contact-notice">
                <p class="no-contact-title">✅ お振り込み後のご連絡は<span class="no-contact-keep"><span class="no-contact-emph">不要</span>です</span></p>
                <p>入金は事務局が随時オンラインで確認しています。期限を過ぎても確認できない場合のみ、事務局からご連絡します。</p>
                <p class="font-bold mt-1">事務局から連絡がなければ、無事に届いています。ご安心ください。</p>
            </div>
        </section>`}

        <div class="confirm-final-note">
            お申し込み後の内容変更（プロフィール画像・出展メニュー・自己紹介文等）は原則できません。
        </div>
    `;
}

/**
 * 確認画面に出す金額。サーバー（GASの calculateTotal）と同じ規則で計算する。
 * 会員は早割の対象外（通常価格）で、代わりに会員割引が入る。
 * ここがずれると、確認画面と確認メールで金額が食い違ってしまう。
 */
function calculateConfirmFee() {
    const lines = [];
    let total = 0;
    const isMember = document.querySelector('input[name="isMember"]:checked')?.value === '1';

    if (selectedBooth) {
        const useEarly = isEarlyBird() && !isMember;
        const boothPrice = useEarly ? selectedBooth.prices.earlyBird : selectedBooth.prices.regular;
        lines.push({ label: `${selectedBooth.name}${useEarly ? '（早割）' : ''}`, amount: boothPrice });
        total += boothPrice;

        if (optionValues.staff > 0) {
            const cost = optionValues.staff * CONFIG.unitPrices.staff;
            lines.push({ label: `参加人数の追加 ×${optionValues.staff}`, amount: cost });
            total += cost;
        }
        if (optionValues.chairs > 0) {
            const cost = optionValues.chairs * CONFIG.unitPrices.chair;
            lines.push({ label: `椅子の追加 ×${optionValues.chairs}`, amount: cost });
            total += cost;
        }
        if (optionValues.power) {
            lines.push({ label: 'コンセント使用', amount: CONFIG.unitPrices.power });
            total += CONFIG.unitPrices.power;
        }
        const workshopSlot = getSelectedWorkshopSlot();
        if (workshopSlot) {
            const workshopPrice = getWorkshopSettings().price;
            lines.push({ label: `ワークショップブース（${workshopSlot.label}）`, amount: workshopPrice });
            total += workshopPrice;
        }
    }

    if (optionValues.partyCount > 0) {
        const cost = optionValues.partyCount * CONFIG.unitPrices.party;
        lines.push({ label: `懇親会 ×${optionValues.partyCount}`, amount: cost });
        total += cost;
    }

    let memberNote = '';
    if (isMember && CONFIG.memberDiscount) {
        lines.push({ label: '会員様特別割引', amount: -CONFIG.memberDiscount });
        total -= CONFIG.memberDiscount;
        memberNote = isEarlyBird()
            ? '※ 協会会員の方は早割の対象外となり、通常価格から会員割引を適用しています。'
            : '';
    }

    return { lines, total, memberNote };
}

function formatYenDisplay(amount) {
    const sign = amount < 0 ? '−' : '';
    return `${sign}¥${Math.abs(amount).toLocaleString()}`;
}

// ========================================
// 紹介スライドのプレビュー
// ========================================
/**
 * 紹介スライド（Googleスライドのテンプレート）の寸法。単位はpt（スライド全体 810×1012.5）。
 * テンプレートの図形の位置・大きさ・フォントをそのまま写している。
 * 枠の配置は開催をまたいで変えない前提。背景だけは開催ごとに変わるため、
 * テンプレートから取り出して使う（loadSlideBackground）。
 *
 * 出展名は灰色の帯（上端435.86・高さ116.88）の中で上下中央に置く。
 * テンプレートの出展名テキストボックスも、帯と同じ位置・高さで「垂直方向の配置：中央」にしておくこと
 * （上揃えのままだと、1行のときだけ文字が帯の上に寄る）。
 *
 * 行数の上限は、テンプレートの枠に収まる行数（出展名は灰色の帯に2行、
 * メニューは黄色い枠に7行）。1行の文字数は全角での目安。
 */
const SLIDE_LAYOUT = {
    width: 810,
    height: 1012.5,
    name: { left: 23.09, top: 435.86, width: 763.82, height: 116.88, inset: 11.4, fontSize: 45, lineHeight: 1.2, maxLines: 2, charsPerLine: 16 },
    menu: { left: 18.31, top: 617.65, width: 773.39, inset: 11.4, fontSize: 35, lineHeight: 1.18, maxLines: 7, charsPerLine: 21 },
    // 入力中に画面上部へ出すプレビューの切り抜き範囲（編集中の欄のまわりだけを見せる）
    crops: {
        exhibitorName: { top: 425, height: 138 },
        menuName: { top: 566, height: 386 },
    },
};

// 入力中プレビューを出す欄
const SLIDE_FIELDS = ['exhibitorName', 'menuName'];

function initSlidePreview() {
    const toggleBtn = document.getElementById('toggleSlidePreviewBtn');
    const live = document.getElementById('liveSlidePreview');
    const setLiveOpen = (open) => {
        live.classList.toggle('hidden', !open);
        toggleBtn.textContent = open ? '🖼️ 全体プレビューを閉じる' : '🖼️ スライド全体をプレビュー（写真・背景つき）';
        if (open) renderSlidePreview(live);
    };
    if (toggleBtn && live) {
        toggleBtn.addEventListener('click', () => setLiveOpen(live.classList.contains('hidden')));

        // 出展名・メニューの欄を選んだら、ボタンを押さなくても全体プレビューを開く。
        // 入力を終えた後も見返せるよう、欄を離れても開いたままにする
        SLIDE_FIELDS.forEach(name => {
            document.querySelector(`[name="${name}"]`)?.addEventListener('focus', () => {
                if (live.classList.contains('hidden')) setLiveOpen(true);
            });
        });
    }

    initSlideDock();
    loadSlideBackground();

    // 1文字ごとに描き直す（文字だけを差し替えるので軽い）
    let frameRequested = false;
    SLIDE_FIELDS.forEach(name => {
        document.querySelector(`[name="${name}"]`)?.addEventListener('input', () => {
            if (frameRequested) return;
            frameRequested = true;
            requestAnimationFrame(() => {
                frameRequested = false;
                updateSlideDock();
                if (live && !live.classList.contains('hidden')) updateSlidePreview(live);
            });
        });
    });

    // 画面幅が変わったら縮尺を合わせ直す（スマホの縦横回転など）
    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            document.querySelectorAll('.slide-frame').forEach(fitSlideFrame);
        }, 150);
    });
}

// 写真を選び直したときなど、プレビュー全体を作り直す
function refreshLiveSlidePreview() {
    const live = document.getElementById('liveSlidePreview');
    if (!live || live.classList.contains('hidden')) return;
    renderSlidePreview(live);
}

/**
 * スライドに入る文字を取り出す。
 * 出展名は改行位置の指定を残す（空行・前後の空白は落とす）。
 */
function getSlideTexts() {
    const nameRaw = document.querySelector('[name="exhibitorName"]')?.value || '';
    const menuRaw = document.querySelector('[name="menuName"]')?.value || '';
    return {
        exhibitorName: normalizeSlideName(nameRaw),
        menuName: menuRaw.replace(/\r\n?/g, '\n').replace(/\s+$/, ''),
    };
}

function normalizeSlideName(raw) {
    return String(raw || '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n');
}

/**
 * 改行入りの出展名を1行にする（メール・SNS投稿文・確認サイトなど、スライド以外で使う表記）。
 * 英数字どうしは半角スペース、それ以外は全角スペースでつなぐ。
 */
function joinSlideNameLines(slideName) {
    return String(slideName || '').split('\n').reduce((joined, line) => {
        if (!joined) return line;
        const bothAscii = /[\x21-\x7e]$/.test(joined) && /^[\x21-\x7e]/.test(line);
        return joined + (bothAscii ? ' ' : '　') + line;
    }, '');
}

/**
 * スライドのプレビューを container に描画し、行数の判定結果を返す（写真・背景つきの全体表示）。
 * @return {Promise<{overflow: boolean}>}
 */
async function renderSlidePreview(container) {
    if (!container) return { overflow: false };

    container.innerHTML = `
        <div class="slide-frame">${buildSlideCanvasHtml({ withPhoto: true })}</div>
        <div class="slide-check"></div>
    `;
    applySlideBackground(container);
    return updateSlidePreview(container);
}

// 文字だけを差し替えて測り直す（入力のたびに呼ばれる）
async function updateSlidePreview(container) {
    const frame = container?.querySelector('.slide-frame');
    if (!frame) return { overflow: false };

    const texts = getSlideTexts();
    const checks = fillSlideTexts(frame, texts);
    renderSlideCheck(container.querySelector('.slide-check'), texts, checks, true);

    // テンプレートと同じフォントで測らないと、行数の判定が狂う。
    // 新しく打った文字の分のフォントが届いたら測り直す
    const fontsReady = await loadSlideFonts(texts.exhibitorName + texts.menuName);
    const latest = getSlideTexts();
    if (latest.exhibitorName !== texts.exhibitorName || latest.menuName !== texts.menuName) {
        return { overflow: checks.name.overflow || checks.menu.overflow };
    }
    const settled = fillSlideTexts(frame, texts);
    renderSlideCheck(container.querySelector('.slide-check'), texts, settled, fontsReady);
    return { overflow: settled.name.overflow || settled.menu.overflow };
}

function fillSlideTexts(frame, texts) {
    frame.querySelector('[data-role="name"]').innerHTML = slideParagraphsHtml(texts.exhibitorName, '（出展名）');
    frame.querySelector('[data-role="menu"]').innerHTML = slideParagraphsHtml(texts.menuName, '（出展メニュー）');
    fitSlideFrame(frame);
    return {
        name: measureSlideText(frame.querySelector('[data-role="name"]'), SLIDE_LAYOUT.name),
        menu: measureSlideText(frame.querySelector('[data-role="menu"]'), SLIDE_LAYOUT.menu),
    };
}

function slideParagraphsHtml(text, placeholder) {
    if (!text) return `<div class="sl-para sl-placeholder">${escapeHtml(placeholder)}</div>`;
    // スライドでは改行ごとに段落が分かれる。空行も1行分の高さを取る
    return text.split('\n').map(line => `<div class="sl-para">${escapeHtml(line) || '&#8203;'}</div>`).join('');
}

function renderSlideCheck(el, texts, checks, fontsReady) {
    if (!el) return;
    el.innerHTML = [
        slideCheckHtml('出展名', texts.exhibitorName, checks.name, SLIDE_LAYOUT.name),
        slideCheckHtml('メニュー', texts.menuName, checks.menu, SLIDE_LAYOUT.menu),
        `<p class="slide-check-note">※ 実際のスライドと、改行位置が1〜2文字ずれることがあります。${fontsReady ? '' : '（フォントを読み込めなかったため、目安の表示です）'}</p>`,
    ].join('');
}

function buildSlideCanvasHtml({ withPhoto }) {
    const eventNumber = (CONFIG.eventName || '').match(/第.+回/)?.[0] || CONFIG.eventName || '';
    const title = `${eventNumber}ぶち癒しフェスタin東京`;
    const footer = `${CONFIG.eventDate || ''}${CONFIG.eventLocation || ''}`;

    // 写真: 送信される写真 → 前回の写真 → 未選択の表示
    let photoSrc = '';
    if (withPhoto && compressedPhoto) {
        photoSrc = `data:${compressedPhoto.mimeType};base64,${compressedPhoto.base64}`;
    } else if (withPhoto && document.getElementById('usePreviousPhoto')?.checked) {
        photoSrc = document.getElementById('prevPhotoImg')?.src || '';
    }

    const name = SLIDE_LAYOUT.name;
    const menu = SLIDE_LAYOUT.menu;
    const nameStyle = `left:${name.left}px;top:${name.top}px;width:${name.width}px;height:${name.height}px;`
        + `padding:0 ${name.inset}px;font-size:${name.fontSize}px;line-height:${name.lineHeight};`;
    const menuStyle = `left:${menu.left}px;top:${menu.top}px;width:${menu.width}px;padding:${menu.inset}px;`
        + `font-size:${menu.fontSize}px;line-height:${menu.lineHeight};`;

    return `
        <div class="slide-canvas">
            <div class="sl-title">${escapeHtml(title)}</div>
            <div class="sl-seat">No.</div>
            <div class="sl-photo">${photoSrc ? `<img src="${escapeHtml(photoSrc)}" alt="" onload="fitSlidePhoto(this)">` : '<span>プロフィール画像</span>'}</div>
            <div class="sl-band"></div>
            <div class="sl-name" style="${nameStyle}"><div class="sl-text" data-role="name"></div></div>
            <div class="sl-menu-box"></div>
            <div class="sl-menu-label">メニュー</div>
            <div class="sl-menu" style="${menuStyle}"><div class="sl-text" data-role="menu"></div></div>
            <div class="sl-footer">${escapeHtml(footer)}</div>
        </div>
    `;
}

/**
 * 写真を、縦横比を保ったままテンプレートの写真枠に収める（はみ出す側を枠に合わせる）。
 * 枠と縦横比が違う写真は、切り取らずに上下または左右に余白を空けて全体を見せる。
 * 角丸は写真そのものに付ける（余白側に角丸が浮かないように）。
 */
function fitSlidePhoto(img) {
    const box = img.parentElement;
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    if (!box || !naturalWidth || !naturalHeight) return;

    const scale = Math.min(box.clientWidth / naturalWidth, box.clientHeight / naturalHeight);
    img.style.width = `${naturalWidth * scale}px`;
    img.style.height = `${naturalHeight * scale}px`;
}

/**
 * 枠の幅に合わせてスライドを縮小する（スライドの寸法は固定のまま描いて縮める）。
 * 切り抜き表示（data-crop）のときは、その範囲だけを見せ、高さの上限（data-max-height）にも収める。
 */
function fitSlideFrame(frame) {
    if (!frame) return;
    const canvas = frame.querySelector('.slide-canvas');
    const frameWidth = frame.clientWidth;
    if (!canvas || !frameWidth) return;

    const crop = SLIDE_LAYOUT.crops[frame.dataset.crop];
    if (!crop) {
        const scale = frameWidth / SLIDE_LAYOUT.width;
        canvas.style.transform = `scale(${scale})`;
        frame.style.height = `${SLIDE_LAYOUT.height * scale}px`;
        return;
    }

    const maxHeight = Number(frame.dataset.maxHeight) || Infinity;
    const scale = Math.min(frameWidth / SLIDE_LAYOUT.width, maxHeight / crop.height);
    const offsetX = (frameWidth - SLIDE_LAYOUT.width * scale) / 2;
    canvas.style.transform = `translate(${offsetX}px, 0) scale(${scale}) translate(0, ${-crop.top}px)`;
    frame.style.height = `${crop.height * scale}px`;
}

// ----------------------------------------
// 背景（開催ごとに変わるため、テンプレートから取り出す）
// ----------------------------------------
let slideBackgroundUrl = null; // null: 取得前 / '': 取得できず
let slideBackgroundPromise = null;

/**
 * 管理画面で設定したスライドテンプレートの背景画像を読み込む。
 * 取れなければ無地で表示する（文字の収まりの確認には影響しない）。
 */
function loadSlideBackground() {
    if (slideBackgroundPromise) return slideBackgroundPromise;

    const templates = CONFIG.slideTemplates || {};
    const templateId = templates.earlySns || templates.lateSns || templates.venue || '';
    slideBackgroundPromise = new Promise(resolve => {
        if (!templateId || !CONFIG.workerUrl) {
            resolve('');
            return;
        }
        const src = `${CONFIG.workerUrl}/api/public/slide-background?t=${encodeURIComponent(templateId)}`;
        const img = new Image();
        img.onload = () => resolve(src);
        img.onerror = () => resolve('');
        img.src = src;
    }).then(src => {
        slideBackgroundUrl = src;
        applySlideBackground(document);
        return src;
    });
    return slideBackgroundPromise;
}

function applySlideBackground(root) {
    if (!slideBackgroundUrl) return;
    root.querySelectorAll('.slide-canvas').forEach(canvas => {
        canvas.style.backgroundImage = `url("${slideBackgroundUrl}")`;
    });
}

// ----------------------------------------
// 入力中プレビュー（画面上部に出す）
// ----------------------------------------
/**
 * 出展名・メニューを入力している間、編集中の欄のスライド上の見え方を画面上部に出す。
 *
 * スマホではキーボードで画面の半分が隠れ、欄の下に置いたプレビューは見えなくなる。
 * そこで見えている範囲（visualViewport）の上端に貼り付け、入力欄はその下に来るようにずらす。
 * 高さは見えている範囲の4割までに抑え、入力欄の場所を残す。
 */
let slideDockField = null;     // 表示中の欄の name（非表示なら null）
let slideDockDismissed = false; // 「閉じる」を押したら、その欄を離れるまで出さない

function initSlideDock() {
    const dock = document.createElement('div');
    dock.id = 'slideDock';
    dock.className = 'slide-dock hidden';
    dock.innerHTML = `
        <div class="slide-dock-inner">
            <div class="slide-dock-head">
                <span id="slideDockTitle">スライドでの見え方</span>
                <button type="button" id="slideDockClose" class="slide-dock-close">閉じる ✕</button>
            </div>
            <div id="slideDockView"></div>
            <div id="slideDockCheck" class="slide-dock-check"></div>
        </div>
    `;
    document.body.appendChild(dock);

    // ボタンを押してもフォーカスが入力欄から外れないようにする（外れるとキーボードが閉じる）
    const closeBtn = dock.querySelector('#slideDockClose');
    closeBtn.addEventListener('mousedown', e => e.preventDefault());
    closeBtn.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    closeBtn.addEventListener('touchend', e => { e.preventDefault(); dismissSlideDock(); });
    closeBtn.addEventListener('click', dismissSlideDock);

    SLIDE_FIELDS.forEach(name => {
        const field = document.querySelector(`[name="${name}"]`);
        if (!field) return;
        field.addEventListener('focus', () => showSlideDock(name));
        field.addEventListener('blur', () => {
            // 出展名→メニューのように隣の欄へ移るときは閉じない
            setTimeout(() => {
                const active = document.activeElement?.getAttribute('name');
                if (!SLIDE_FIELDS.includes(active)) hideSlideDock();
            }, 150);
        });
    });

    const reposition = () => {
        if (!slideDockField) return;
        positionSlideDock();
    };
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', () => {
            if (!slideDockField) return;
            positionSlideDock();
            // キーボードが開いて見える範囲が狭くなったら、入力欄をプレビューの下に出し直す
            keepFieldBelowDock();
        });
        window.visualViewport.addEventListener('scroll', reposition);
    }
    window.addEventListener('scroll', reposition, { passive: true });
}

function showSlideDock(fieldName) {
    const dock = document.getElementById('slideDock');
    if (!dock) return;
    if (slideDockField !== fieldName) slideDockDismissed = false;
    slideDockField = fieldName;
    if (slideDockDismissed) return;

    const view = document.getElementById('slideDockView');
    view.innerHTML = `<div class="slide-frame slide-frame-crop" data-crop="${fieldName}">${buildSlideCanvasHtml({ withPhoto: false })}</div>`;
    applySlideBackground(view);
    document.getElementById('slideDockTitle').textContent =
        fieldName === 'exhibitorName' ? 'スライドでの見え方（出展名）' : 'スライドでの見え方（メニュー）';

    dock.classList.remove('hidden');
    positionSlideDock();
    updateSlideDock();
    // キーボードが開き終わるのを待ってから位置を合わせる（開く速さは端末によって違う）
    setTimeout(keepFieldBelowDock, 350);
}

function hideSlideDock() {
    slideDockField = null;
    slideDockDismissed = false;
    document.getElementById('slideDock')?.classList.add('hidden');
}

function dismissSlideDock() {
    slideDockDismissed = true;
    document.getElementById('slideDock')?.classList.add('hidden');
}

function positionSlideDock() {
    const dock = document.getElementById('slideDock');
    if (!dock || dock.classList.contains('hidden')) return;

    const vv = window.visualViewport;
    const top = vv ? vv.offsetTop : 0;
    const left = vv ? vv.offsetLeft : 0;
    const width = vv ? vv.width : window.innerWidth;
    const height = vv ? vv.height : window.innerHeight;

    dock.style.transform = `translate(${left}px, ${top}px)`;
    dock.style.width = `${width}px`;

    // 見えている範囲の4割まで（見出し・判定の行の分を引く）
    const frame = dock.querySelector('.slide-frame');
    if (frame) {
        frame.dataset.maxHeight = String(Math.max(60, height * 0.4 - 56));
        fitSlideFrame(frame);
    }
}

async function updateSlideDock() {
    const dock = document.getElementById('slideDock');
    if (!slideDockField || !dock || dock.classList.contains('hidden')) return;
    const frame = dock.querySelector('.slide-frame');
    if (!frame) return;

    const render = (fontsReady) => {
        const texts = getSlideTexts();
        const checks = fillSlideTexts(frame, texts);
        const isName = slideDockField === 'exhibitorName';
        document.getElementById('slideDockCheck').innerHTML = slideDockCheckHtml(
            isName ? texts.exhibitorName : texts.menuName,
            isName ? checks.name : checks.menu,
            isName ? SLIDE_LAYOUT.name : SLIDE_LAYOUT.menu,
            fontsReady
        );
        return texts;
    };

    const texts = render(true);
    const fontsReady = await loadSlideFonts(texts.exhibitorName + texts.menuName);
    const latest = getSlideTexts();
    if (latest.exhibitorName === texts.exhibitorName && latest.menuName === texts.menuName) {
        render(fontsReady);
    }
}

function slideDockCheckHtml(text, check, layout, fontsReady) {
    const note = fontsReady ? '' : '（目安）';
    if (!text) return `<span class="slide-dock-muted">入力するとここに表示されます</span>`;
    if (check.overflow) {
        return `<span class="slide-dock-ng">⚠️ ${check.lines}行：枠からはみ出します（最大${layout.maxLines}行）${note}</span>`;
    }
    const tip = check.orphans.length
        ? `<span class="slide-dock-tip">💡「${escapeHtml(check.orphans[0])}」だけ次の行に送られています</span>`
        : '';
    return `<span class="slide-dock-ok">✓ ${check.lines}行 / 最大${layout.maxLines}行${note}</span>${tip}`;
}

/**
 * 入力欄がプレビューの裏に隠れないよう、プレビューのすぐ下に来るまでページをずらす。
 */
function keepFieldBelowDock() {
    if (!slideDockField || slideDockDismissed) return;
    const field = document.querySelector(`[name="${slideDockField}"]`);
    const dock = document.getElementById('slideDock');
    if (!field || !dock || dock.classList.contains('hidden')) return;

    const vv = window.visualViewport;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewHeight = vv ? vv.height : window.innerHeight;
    const dockBottom = viewTop + dock.getBoundingClientRect().height;
    const rect = field.getBoundingClientRect();
    const margin = 8;

    if (rect.top < dockBottom + margin) {
        window.scrollBy(0, rect.top - dockBottom - margin);
    } else if (rect.top + Math.min(rect.height, 96) > viewTop + viewHeight) {
        window.scrollBy(0, rect.top - dockBottom - margin);
    }
}

// ----------------------------------------
// フォントと行数の判定
// ----------------------------------------
async function loadSlideFonts(text) {
    if (!document.fonts || !document.fonts.load) return false;
    const sample = text || 'あ';
    const load = Promise.all([
        document.fonts.load(`45px "Dela Gothic One"`, sample),
        document.fonts.load(`700 35px "M PLUS 1p"`, sample),
    ]).then(results => results.every(faces => faces.length > 0));
    // 回線が遅いときに確認画面ごと待たせないよう、上限を切る
    const timeout = new Promise(resolve => setTimeout(() => resolve(false), 4000));
    try {
        return await Promise.race([load, timeout]);
    } catch (e) {
        console.warn('Slide font load failed:', e);
        return false;
    }
}

/**
 * スライド上で何行になるかを測る。
 * 行の高さは固定（fontSize × lineHeight）なので、段落の高さから行数が決まる。
 * あわせて、最後の行に1〜2文字だけ送られている段落（「税\n別）」のような泣き別れ）を拾う。
 */
function measureSlideText(textEl, layout) {
    const result = { lines: 0, overflow: false, orphans: [] };
    if (!textEl || textEl.querySelector('.sl-placeholder')) return result;

    const lineHeightPx = layout.fontSize * layout.lineHeight;
    textEl.querySelectorAll('.sl-para').forEach(para => {
        const paraLines = Math.max(1, Math.round(para.offsetHeight / lineHeightPx));
        result.lines += paraLines;

        if (paraLines > 1) {
            const lastLine = lastVisualLineText(para);
            if (lastLine && [...lastLine].length <= 2) result.orphans.push(lastLine);
        }
    });
    result.overflow = result.lines > layout.maxLines;
    return result;
}

// 段落の最後の見た目上の行の文字列を返す
function lastVisualLineText(para) {
    const node = para.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return '';
    const text = node.textContent;
    const range = document.createRange();
    let lastTop = null;
    let lastStart = 0;
    let offset = 0;
    for (const ch of text) {
        range.setStart(node, offset);
        range.setEnd(node, offset + ch.length);
        const rect = range.getClientRects()[0];
        if (rect && rect.width > 0) {
            if (lastTop === null || rect.top > lastTop + rect.height / 2) {
                lastTop = rect.top;
                lastStart = offset;
            }
        }
        offset += ch.length;
    }
    return text.slice(lastStart).trim();
}

function slideCheckHtml(label, text, check, layout) {
    if (!text) {
        return `<p class="slide-check-row slide-check-empty">${escapeHtml(label)}: 未入力です</p>`;
    }
    if (check.overflow) {
        return `<p class="slide-check-row slide-check-ng">⚠️ ${escapeHtml(label)}: ${check.lines}行（枠に収まるのは${layout.maxLines}行まで）。`
            + `枠からはみ出します。文字数を減らすか、改行位置を調整してください。</p>`;
    }
    const orphanTip = check.orphans.length
        ? `<br><span class="slide-check-tip">💡「${escapeHtml(check.orphans[0])}」だけが次の行に送られています。改行位置を調整すると読みやすくなります。</span>`
        : '';
    return `<p class="slide-check-row slide-check-ok">✓ ${escapeHtml(label)}: ${check.lines}行 / 最大${layout.maxLines}行（1行 全角${layout.charsPerLine}文字程度）${orphanTip}</p>`;
}
