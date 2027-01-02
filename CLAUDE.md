# ぶち癒やしフェスタ 作業メモ

## GAS（gas/）の変更を本番へ反映する流れ

1. `gas/` の変更をブランチでコミットし、プルリクエストを作って `main` へマージする。
   - `main` へのマージまでは Claude に任せてよい（持ち主の了承済み）。
2. 持ち主が管理画面の「🚀 デプロイ」タブで「GASをデプロイ」を押す。
   - GitHub の `main` にある `gas/code.gs`・`gas/mail_template.html`・`gas/admin_mail_template.html` が
     Apps Script へ反映され、同じ公開URLのまま新しいバージョンになる（`selfUpdateFromRepo`）。
   - デプロイボタンは持ち主が押す。Claude は押さない。

Apps Script エディタへの貼り付けや clasp は使わない。

## 確認メールとLINE通知

申込時の確認メール（`gas/mail_template.html`）と、同じ内容を送るLINE通知
（`gas/code.gs` の `buildLineConfirmationText`）は、片方を直したらもう片方も合わせる。

## 座席配置（admin/seats/）

- 図面の画面と並べ方の計算、AI（MCP）の入口は別リポジトリ `bayashichan/smart-booth-allocator`（Vercel、`main` から自動デプロイ）。
  `admin/seats/` はそれを iframe で開き、postMessage で「読む・保存する」を中継する。管理パスワードは iframe に渡さない。
- 配置の保存先は Worker の `/api/seats/`（`worker/src/seating.js`、D1）。管理画面とAIが同じ配置を編集する。
  R2の画像用バケットは公開URLが付いているので、配置や接続キーを置かない。
- 申込データの読み取りと座席番号の書き込みは GAS の `get_seating_applicants` / `write_seat_numbers`。
  氏名・メール・電話・住所は座席配置へ渡さない。備考に氏名で書かれた相手（「○○さんの隣を希望」）は、
  GASの中で氏名と照らし合わせ、申込のキーと文中の位置だけを `mentions` で渡す。
- 隣・近く・離すなどの希望、メニューの系統（手相・タロットなど。人が直した分だけ）は、配置データの中に保存する。
  画面の「希望・メニュー」とAIの `list_seating_needs` / `set_wishes` / `set_menu_genres` / `arrange_by_wishes` は同じものを扱う。
- 両方のリポジトリにまたがる変更は、`smart-booth-allocator` を先に `main` へ入れる。
- AIの接続キーでできるのは配置の読み書きと復元まで。シートへの書き込みとキーの発行は管理者だけ。

## 出展者の個人情報

- GASのURLは公開リポジトリに載っていて、誰でも直接呼べる（管理画面のパスワードは通らない）。
  氏名・連絡先を返す操作や、それが載ったメールを送る操作を足すときは、必ずPOSTにして
  `verifyAdminAccessToken(params.accessToken)` で確かめ、Workerからは所有アカウントのトークンを添えて呼ぶ。
- Driveの中身（フォルダの一覧・画像）を返す操作も同じ扱いにする。申込時の写真は「氏名.jpg」という名前で
  保存しているので、ファイル名やファイルIDから氏名が分かる。写真のURL（`photoUrl`）も公開側へ出さない。
- GETの `get_exhibitors` は内容確認ページ用で、`PUBLIC_EXHIBITOR_FIELDS` の項目だけを返す。
- 出展者紹介（`/exhibitors/`）に出す写真は、Workerが別の名前でR2へ写したものだけ（`worker/src/exhibitor-photos.js`）。
  写しの名前はファイルIDのハッシュにして、名前からもとのファイルをたどれないようにする。
  ページへは、Workerの `/api/public/exhibitor-photo/` から返す。この入口は、写しの置き場所のほかのファイルを返さない。
  R2の公開URL（`R2_PUBLIC_URL`）からは、2027年1月に確かめたとき何も読めなかったので、写真には使わない。
  DriveのファイルIDが入る順番待ちはD1に置く。写す対象は、管理画面で設定した申込シートの、いま一覧に載っている出展者だけ。
- Google連携のトークンはD1（`worker/src/google-token.js`）に置く。R2は公開URLが付いているので、秘密の値を置かない。
- 出展者紹介に載せる会場図（`exhibitors/script.js` の `MAP_IMAGE`）は、出展名と席番号だけの図にする。氏名が入った図は置かない。
- 確かめるテストは `worker/test/personal-data.test.mjs` と `worker/test/exhibitor-photos.test.mjs`。
