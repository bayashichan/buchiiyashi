/**
 * GASのWebアプリとの通信
 *
 * GASのURLは公開リポジトリに載っていて誰でも呼べる。出展者の氏名・連絡先を扱う操作は、
 * 管理画面の認証を通ったリクエストにだけ所有アカウントのトークンを添えて頼む
 * （GAS側は gas/code.gs の verifyAdminAccessToken で確かめる）。
 */

import { getGoogleUserAccessToken } from './google-oauth.js';

/**
 * GASからの応答をJSONとして読む。
 *
 * GASが例外を投げたり承認が必要な状態だと、JSONではなくHTMLのエラーページが返る。
 * それをそのままJSONとして読むと「Unexpected token '<'」としか分からず、
 * Googleが何を言っているのか追えない。中身を添えて投げ直す。
 */
export function parseGasResponseText(text, status) {
    try {
        return JSON.parse(text);
    } catch (e) {
        const snippet = text
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 400);
        throw new Error(
            `GASがJSONではない応答を返しました (HTTP ${status})。\n`
            + `Googleからの表示: ${snippet || '(本文なし)'}`
        );
    }
}

// GASのWebアプリへPOSTしてJSONを受け取る
export async function postToGas(env, payload) {
    const response = await fetch(env.GAS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow'
    });

    return parseGasResponseText(await response.text(), response.status);
}

/**
 * 所有アカウント本人のトークンを添えてGASへPOSTする（GASの verifyAdminAccessToken が確かめる）。
 * GASのURLは誰でも呼べるので、出展者のデータを読み書きする操作はこちらを使う。
 */
export async function postToGasAsOwner(env, payload) {
    const accessToken = await getGoogleUserAccessToken(env);
    const result = await postToGas(env, { ...payload, accessToken });
    if (!result.success) {
        const message = result.error || 'GASでの処理に失敗しました';
        throw new Error(message.startsWith('未対応のアクションです')
            ? 'GASがまだ新しくなっていません。管理画面の「🚀 デプロイ」タブで「GASをデプロイ」を押してください'
            : message);
    }
    return result;
}

/**
 * GASのWebアプリをGETで叩いてJSONを受け取る。
 *
 * paramsはクエリパラメータ。値がnull/undefinedのものは付けない。
 * POST側と同じく、HTMLが返ったらGoogleの文言を添えて投げ直す。
 */
export async function getGasJson(env, params) {
    const gasUrl = new URL(env.GAS_URL);
    Object.entries(params).forEach(([key, value]) => {
        if (value !== null && value !== undefined && value !== '') {
            gasUrl.searchParams.append(key, value);
        }
    });

    const response = await fetch(gasUrl.toString(), {
        method: 'GET',
        headers: { 'User-Agent': 'Cloudflare-Worker' },
        redirect: 'follow'
    });

    return parseGasResponseText(await response.text(), response.status);
}

/**
 * 所有アカウントのトークンを添えて、GASからデータを読む（gas/code.gs の handleOwnerReadAction）。
 *
 * GASの反映は持ち主が管理画面のボタンを押したときなので、Workerだけ先に新しくなる間がある。
 * まだ古いGASは「未対応のアクション」を返すので、その間だけ以前と同じGETで読む。
 */
export async function readGasAsOwner(env, params) {
    const accessToken = await getGoogleUserAccessToken(env);
    const result = await postToGas(env, { ...params, accessToken });
    if (result && !result.success && String(result.error || '').startsWith('未対応のアクションです')) {
        return getGasJson(env, params);
    }
    return result;
}
