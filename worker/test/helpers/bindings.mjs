/**
 * Workerのバインディング（D1・R2）の代わり。テストどうしで使い回す。
 */

import { DatabaseSync } from 'node:sqlite';

/** D1 と同じ呼び方ができる、手元の SQLite。中身を直接確かめるときは .sqlite を使う */
export function fakeD1() {
    const sqlite = new DatabaseSync(':memory:');
    const statement = (sql, params = []) => ({
        bind: (...values) => statement(sql, values),
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } })
    });
    return { sqlite, prepare: sql => statement(sql) };
}

/** Googleアカウントを連携済みの D1（リフレッシュトークンは 'refresh'） */
export function connectedD1() {
    const db = fakeD1();
    db.sqlite.exec(`
        CREATE TABLE google_oauth_token (id INTEGER PRIMARY KEY CHECK (id = 1), refresh_token TEXT NOT NULL, connected_at TEXT);
        INSERT INTO google_oauth_token VALUES (1, 'refresh', '2026-12-01T00:00:00.000Z');
    `);
    return db;
}

/** 中身を Map（.store）で持つ R2 */
export function fakeR2(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        store,
        get: async key => (store.has(key) ? { text: async () => store.get(key) } : null),
        put: async (key, body) => { store.set(key, body); },
        delete: async key => { store.delete(key); }
    };
}
