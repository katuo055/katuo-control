# KATUO CONTROL V3 — サーバーWeb管理システム

Discord Bot (FadeHost) ⇄ Cloudflare Worker / D1 ⇄ GitHub Pages。

## 今回追加
- 認証ルールをWebから編集・下書き保存・Discordへ投稿。チャンネル＋付与ロールも同じ画面で選択。
- Discordの「✅ Check / 同意して認証」ボタンを押すと、Botが安全性を再確認して認証ロールを付与。既存 `katuo:verify:v1` を利用し、再起動してもボタンを維持。
- レベリング：XP獲得ON/OFF・1投稿の最小/最大XP・クールダウン・通知をWebから設定。
- レベル報酬：Lv1～1000まで、最大30件の到達ロールを設定・削除。すでに達成しているメンバーは次のXP獲得時にも付与。
- 実績報酬：実績ごとにロールを選択。変更前に達成済みの実績には自動的に遡及付与されません。
- Web初期設定：ルール・ウェルカム・ログ・モデレーション・実績通知チャンネル、認証ロール、参加退出通知テキストとON/OFF。
- 自動返信・カスタム応答（V2から引き継ぎ）およびレベル設定・自動モデレーション設定。
- 既存XP・実績・認証記録・処罰記録は削除しません。

## 反映順序（バックアップ推奨）
1. FadeHostの `/data` と Cloudflare D1 をバックアップする。SecretやTokenは共有しない。
2. **D1の追加SQLはV3 Workerが初回の認証済みAPIアクセス時に自動実行します。** 0002 + 0003の11テーブルを `CREATE TABLE IF NOT EXISTS` のみで追加。既存 `guilds` テーブルが見つからない場合は自動更新を拒否。D1 ConsoleへのSQL貼り付けは原則不要です。Cloudflare D1 Time TravelはFreeプランで直近7日間の復元に対応しますが、これは独立したエクスポートファイルではありません。
3. **Cloudflare Worker** を `cloudflare/src/index.js` へ更新。既存 `DB` バインディングとOAuth/同期Secretは保持。`GET /health` で200を確認。
4. **FadeHost** に `KatuoBot_FadeHost_V3_ROOT.zip` を展開したファイルを既存ファイルの上へ上書きしDeploy。`/data` を消さない。
5. **GitHub Pages** に `KatuoControl_GitHubPages_V3_UPLOAD.zip` を展開した中身の `index.html`,`app.js`,`style.css`,`config.js` を更新し公開。`main` はバックエンドの更新確認後に更新。
6. サイトでDiscordログインし、管理者権限のあるサーバーを選ぶ。`初期設定` → `ルール・Check認証` → `レベル報酬ロール` を試す。

## GitHub自動デプロイに移行する場合
Cloudflare Workerの既存コードと `wrangler.toml` を同じディレクトリに置き、Cloudflare Build の **Root directory** を `cloudflare` に設定する。Deploy command は `npx wrangler deploy`、Build command は空欄でOK。**実行前に Worker名とD1 ID・Secretが現行と一致すること**を確認する。いったん別ブランチで確認してから本番用 `main` を使う。
FadeHostはBotコード専用リポジトリから自動デプロイする。サイトだけのGitHubリポジトリをBot実行対象にしない。

## 注意
- 管理画面を閲覧できるのは「サーバー管理」権限を持つユーザー。BotもDiscord上で再検証する。
- ロールの付与はBotのロールより下の通常ロールのみ。管理者/モデレーター系権限がついたロールは選択不可。
- Webの保存は `queued` から始まり、Botが実行して成功したら `done` になる。右の更新アイコンや「同期・処理状況」で結果を確認。
- 既に付与済みの認証ロールを、ルール本文変更だけで剥奪することはしない。
- Webサイトから直接BAN/Kick・Discordのチャンネル作成・ロール新規作成・複数ロールパネルの詳細操作は**まだ未対応**。対応済みは上記機能で、「全てのBotコマンドがサイト化済み」ではない。
- ログイン期限切れでは再ログインが必要。
- Discord・FadeHost・Cloudflareへの本番デプロイ、実際のロール授与操作はこの配布時点では未検証。まずテスト用サーバー／チャンネルで確認する。