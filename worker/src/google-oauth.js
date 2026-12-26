/**
 * Google連携（所有アカウント本人のユーザー認証）
 *
 * Apps Script API はサービスアカウントに対応していない。書き込み時に
 * 「アカウントごとの有効化設定がない」として403になるが、サービスアカウントには
 * その設定ページ自体が存在しないため回避できない。
 * またスクリプト自身のトークンを使うと、Apps Scriptが自動作成した既定のCloud
 * プロジェクトに紐づく。このプロジェクトはGoogle管理で利用者が操作できず、
 * Apps Script APIを有効化できない。
 *
 * そこで、所有アカウント本人のOAuth認証を一度だけ通し、そのリフレッシュトークンで
 * デプロイする。認証情報は操作可能なCloudプロジェクトのものになるため、どちらの
 * 制約にも当たらない。
 * 同じトークンは、管理画面からの呼び出しであることをGASに示すためにも使う
 * （gas/code.gs の verifyAdminAccessToken）。
 *
 * リフレッシュトークンの保存先はD1。R2の画像用バケットは公開URLが付いていて、
 * 置いたファイルは誰でも読めるので、資格情報を置かないこと。
 */

const OAUTH_SCOPES = [
    'https://www.googleapis.com/auth/script.projects',
    'https://www.googleapis.com/auth/script.deployments'
].join(' ');

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

// 以前の保存先（公開URLの付いたR2バケット）
const LEGACY_R2_KEY = 'config/google-oauth.json';

const TABLES = [
    // 連携できるアカウントは1つだけ。連携し直すと置き換わる
    `CREATE TABLE IF NOT EXISTS google_oauth_token (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        refresh_token TEXT NOT NULL,
        connected_at  TEXT
    )`,
    // 連携の途中で控えておくstate。1度使ったら消す
    `CREATE TABLE IF NOT EXISTS google_oauth_state (
        state      TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
    )`
];

const tablesReady = new WeakSet();

// 表が無ければ作る。手作業で流す運用だと、コードが先に出て連携が使えなくなるため
async function database(env) {
    const db = env.TICKETS_DB;
    if (!db) throw new Error('TICKETS_DB が未設定です。wrangler.toml のD1バインディングを確認してください');
    if (!tablesReady.has(db)) {
        for (const sql of TABLES) await db.prepare(sql).run();
        tablesReady.add(db);
    }
    return db;
}

// ========================================
// リフレッシュトークンの保存
// ========================================

// R2に古いファイルが無いと確かめ終わったバケット。毎回見にいかないため
const legacyChecked = new WeakSet();

/**
 * 公開バケットに残っている以前のトークンを、D1へ移してからR2の方を消す。
 *
 * D1に書けたあとで消すので、途中で失敗しても連携は失われず、次の呼び出しでやり直せる。
 * D1に既にトークンがあれば（連携し直したあとなら）、古い方では上書きせずに消すだけにする。
 */
export async function moveTokenOutOfPublicBucket(env) {
    const bucket = env.R2_BUCKET;
    if (!bucket || legacyChecked.has(bucket)) return;

    const stored = await bucket.get(LEGACY_R2_KEY);
    if (stored) {
        const { refresh_token, connected_at } = JSON.parse(await stored.text());
        const db = await database(env);
        await db.prepare(
            `INSERT INTO google_oauth_token (id, refresh_token, connected_at) VALUES (1, ?, ?)
             ON CONFLICT(id) DO NOTHING`
        ).bind(refresh_token, connected_at || null).run();
        await bucket.delete(LEGACY_R2_KEY);
        console.log('Google連携のトークンをR2からD1へ移しました');
    }
    legacyChecked.add(bucket);
}

// 保存済みのトークン { refresh_token, connected_at }。未連携なら null
async function loadToken(env) {
    try {
        await moveTokenOutOfPublicBucket(env);
    } catch (error) {
        // 移し終えていればD1の方で動ける。残りは次の呼び出し（cronは5分ごと）でやり直す
        console.error('R2に残っているトークンの移動に失敗:', error.message);
    }
    const db = await database(env);
    return db.prepare('SELECT refresh_token, connected_at FROM google_oauth_token WHERE id = 1').first();
}

async function saveToken(env, refreshToken) {
    const db = await database(env);
    await db.prepare(
        `INSERT INTO google_oauth_token (id, refresh_token, connected_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET refresh_token = excluded.refresh_token, connected_at = excluded.connected_at`
    ).bind(refreshToken, new Date().toISOString()).run();
}

// ========================================
// 連携の開始・完了・解除
// ========================================

// このWorker自身のコールバックURL。OAuthクライアントにこの値の登録が必要
function oauthRedirectUri(requestUrl) {
    return `${new URL(requestUrl).origin}/oauth/google/callback`;
}

// 連携を開始するURLを組み立てる
export async function startGoogleOAuth(env, request, corsHeaders) {
    const missing = [];
    if (!env.GOOGLE_OAUTH_CLIENT_ID) missing.push('GOOGLE_OAUTH_CLIENT_ID');
    if (!env.GOOGLE_OAUTH_CLIENT_SECRET) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
    if (missing.length > 0) {
        return new Response(JSON.stringify({
            error: `Workerから次のシークレットが見えていません: ${missing.join(', ')}`
        }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 第三者にコールバックを踏ませても連携が成立しないよう、stateを控えて照合する
    const state = crypto.randomUUID();
    const db = await database(env);
    await db.prepare('DELETE FROM google_oauth_state WHERE created_at < ?')
        .bind(Date.now() - OAUTH_STATE_TTL_MS).run();
    await db.prepare('INSERT INTO google_oauth_state (state, created_at) VALUES (?, ?)')
        .bind(state, Date.now()).run();

    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', env.GOOGLE_OAUTH_CLIENT_ID);
    url.searchParams.set('redirect_uri', oauthRedirectUri(request.url));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', OAUTH_SCOPES);
    // リフレッシュトークンを受け取るために必要。promptを付けないと2回目以降返らない
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);

    return new Response(JSON.stringify({ url: url.toString() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
}

/**
 * Googleからのリダイレクトを受ける。
 *
 * ブラウザから直接開かれるため管理画面の認証ヘッダーが付かない。
 * 代わりに、連携開始時に控えたstateと一致することを確認する。
 */
export async function handleGoogleOAuthCallback(env, request) {
    const page = (title, body) => new Response(
        `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">`
        + `<meta name="viewport" content="width=device-width, initial-scale=1">`
        + `<title>${title}</title></head>`
        + `<body style="font-family:sans-serif; line-height:1.8; padding:40px; max-width:600px; margin:0 auto;">`
        + body + '</body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } }
    );

    const url = new URL(request.url);
    const error = url.searchParams.get('error');
    if (error) {
        return page('連携できませんでした', `<h1>連携できませんでした</h1><p>${error}</p>`);
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) {
        return page('連携できませんでした', '<h1>連携できませんでした</h1><p>パラメータが足りません。</p>');
    }

    // 取り出すと同時に消す（同じstateは2度使えない）
    const db = await database(env);
    const savedState = await db.prepare('DELETE FROM google_oauth_state WHERE state = ? RETURNING created_at')
        .bind(state).first();
    if (!savedState) {
        return page('連携できませんでした',
            '<h1>連携できませんでした</h1><p>この連携リンクは無効か、期限切れです。管理画面からやり直してください。</p>');
    }
    if (Date.now() - savedState.created_at > OAUTH_STATE_TTL_MS) {
        return page('連携できませんでした',
            '<h1>連携できませんでした</h1><p>連携の有効期限（10分）が切れています。管理画面からやり直してください。</p>');
    }

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code,
            client_id: env.GOOGLE_OAUTH_CLIENT_ID,
            client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
            redirect_uri: oauthRedirectUri(request.url),
            grant_type: 'authorization_code'
        })
    });

    const token = await tokenResponse.json();
    if (!tokenResponse.ok || !token.refresh_token) {
        const reason = token.error_description || token.error || 'リフレッシュトークンが返りませんでした';
        // tokenごと出すと、アクセストークンがWorkerのログに残ることがある
        console.error('OAuth token exchange failed:', tokenResponse.status, reason);
        return page('連携できませんでした', `<h1>連携できませんでした</h1><p>${reason}</p>`);
    }

    await saveToken(env, token.refresh_token);

    return page('連携が完了しました',
        '<h1>✅ 連携が完了しました</h1><p>このタブを閉じて、管理画面に戻ってください。</p>'
        + '<p>「GASをデプロイ」が使えるようになります。</p>');
}

// 連携状態を返す（管理画面の表示用）
export async function getGoogleOAuthStatus(env, corsHeaders) {
    const token = env.TICKETS_DB ? await loadToken(env) : null;

    // 「未設定」だけでは、名前の打ち間違いなのか反映されていないのか切り分けられない。
    // どの名前が見えていないかを返す（値そのものは返さない）
    const missing = [];
    if (!env.GOOGLE_OAUTH_CLIENT_ID) missing.push('GOOGLE_OAUTH_CLIENT_ID');
    if (!env.GOOGLE_OAUTH_CLIENT_SECRET) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
    const configured = missing.length === 0;

    return new Response(JSON.stringify({
        success: true,
        configured,
        missing,
        // D1が無いとリフレッシュトークンを保存できない
        hasStorage: !!env.TICKETS_DB,
        connected: !!token,
        connectedAt: token ? token.connected_at : null
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

/**
 * 連携を解除する。
 *
 * 手元の控えを消すだけでは、トークンそのものはGoogle側で有効なまま残る
 * （連携し直しても、前のトークンは無効にならない）。先にGoogleへ取り消しを頼み、
 * 取り消せたときだけ控えを消す。失敗したときは控えを残し、もう一度押せるようにする。
 */
export async function disconnectGoogleOAuth(env, corsHeaders) {
    const token = await loadToken(env);
    if (token) await revokeAtGoogle(token.refresh_token);

    // R2に残っていると、次に読んだときD1へ移されて連携が復活してしまう
    if (env.R2_BUCKET) await env.R2_BUCKET.delete(LEGACY_R2_KEY);
    const db = await database(env);
    await db.prepare('DELETE FROM google_oauth_token WHERE id = 1').run();

    return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
}

async function revokeAtGoogle(refreshToken) {
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken })
    });
    if (response.ok) return;

    const { error } = await response.json().catch(() => ({}));
    if (error === 'invalid_token') return; // すでに無効になっている

    throw new Error(
        `Google側でトークンを無効にできませんでした（${error || response.status}）。\n`
        + '時間をおいて、もう一度「連携を解除」を押してください。'
    );
}

// 保存済みのリフレッシュトークンからアクセストークンを取得する
export async function getGoogleUserAccessToken(env) {
    if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
        throw new Error('GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET が未設定です');
    }

    const stored = await loadToken(env);
    if (!stored) {
        throw new Error('Googleアカウントが未連携です。デプロイタブの「Googleアカウントを連携」から連携してください');
    }

    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            refresh_token: stored.refresh_token,
            client_id: env.GOOGLE_OAUTH_CLIENT_ID,
            client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
            grant_type: 'refresh_token'
        })
    });

    const token = await response.json();
    if (!response.ok || !token.access_token) {
        // 連携が取り消された・期限切れの場合はここに来る。やり直せることを伝える
        throw new Error(
            `Googleとの連携が無効になっています（${token.error_description || token.error || response.status}）。\n`
            + 'デプロイタブの「Googleアカウントを連携」からやり直してください。'
        );
    }
    return token.access_token;
}
