/**
 * Google連携（所有アカウントのリフレッシュトークン）の保存先。
 *
 * 出展者の個人情報を返すGASの操作は、このトークンから作る認証で守っている。
 * R2の画像用バケットには公開URLが付いているので、D1に置く。
 * 以前はR2の config/google-oauth.json に置いていたため、残っていれば読んだときにD1へ移し、R2からは消す。
 */

const LEGACY_R2_KEY = 'config/google-oauth.json';

const TABLE = `CREATE TABLE IF NOT EXISTS google_oauth (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    refresh_token TEXT NOT NULL,
    connected_at  TEXT
)`;

const tableReady = new WeakSet();

async function database(env) {
    const db = env.TICKETS_DB;
    if (!db) return null;
    if (!tableReady.has(db)) {
        await db.prepare(TABLE).run();
        tableReady.add(db);
    }
    return db;
}

/** 保存済みの連携を返す。未連携なら null */
export async function loadGoogleToken(env) {
    const db = await database(env);
    const row = db && await db.prepare('SELECT refresh_token, connected_at FROM google_oauth WHERE id = 1').first();
    if (row) return row;

    const stored = env.R2_BUCKET ? await env.R2_BUCKET.get(LEGACY_R2_KEY) : null;
    if (!stored) return null;
    const legacy = JSON.parse(await stored.text());

    if (db) {
        try {
            await saveGoogleToken(env, legacy);
        } catch (error) {
            // 移せなくても連携そのものは使える。次に読むときにもう一度移す
            console.error('Google連携の移し替えに失敗しました:', error.message);
        }
    }
    return legacy;
}

/** 連携を保存する。公開URLの付いたR2に前のものが残っていれば消す */
export async function saveGoogleToken(env, { refresh_token, connected_at }) {
    const db = await database(env);
    if (!db) throw new Error('TICKETS_DB が未設定です。wrangler.toml のD1バインディングを確認してください');

    await db.prepare('INSERT OR REPLACE INTO google_oauth (id, refresh_token, connected_at) VALUES (1, ?, ?)')
        .bind(refresh_token, connected_at || null).run();
    try {
        await env.R2_BUCKET?.delete(LEGACY_R2_KEY);
    } catch (error) {
        // D1だけに残すと、R2のものが消えていないことに誰も気づけない。元に戻して、次の機会にやり直す
        await db.prepare('DELETE FROM google_oauth WHERE id = 1').run();
        throw error;
    }
}

export async function deleteGoogleToken(env) {
    const db = await database(env);
    if (db) await db.prepare('DELETE FROM google_oauth WHERE id = 1').run();
    await env.R2_BUCKET?.delete(LEGACY_R2_KEY);
}
