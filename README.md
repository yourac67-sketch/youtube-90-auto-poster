# YouTube 90人到達 自動投稿システム

Google Cloud Consoleを使わず、Render Cron + Upstash Redis + Make + YouTube連携で動かす構成です。

## 重要な制約

- このプロジェクトはYouTubeの公開チャンネルページを読み取って登録者数を確認します。これは公式APIではないため、YouTube側のページ構造変更・アクセス制限で動かなくなる可能性があります。
- このプロジェクト自体はYouTubeへ直接ログインしたり、パスワードやCookieを扱ったりしません。
- 動画公開はMake側のYouTube連携に任せます。MakeでYouTubeアカウントを接続する際に、Makeが提供するOAuth認証画面を使います。自分でGoogle Cloud ConsoleにOAuthクライアントを作る方式ではありません。
- Make側のYouTubeモジュール・利用プラン・接続可否はアカウントによって異なる場合があります。実際に「Upload a Video」アクションが使えることを確認してください。
- Render Cronは有料のCronサービスです。現在のRender公式ドキュメントではCron Jobごとに最低月額料金があり、実行時間分の料金もかかります。
- 登録者数の表示はYouTube側で丸め・更新遅延が起こる場合があります。90人前後の判定でもページ表示の更新タイミングに依存します。

## 構成

1. Render Cronが5分ごとに `src/check.js` を実行
2. YouTubeの公開チャンネルページから登録者数を読み取る
3. 90人未満なら終了
4. 90人以上ならUpstash Redisで一度だけ処理するロックを取得
5. MakeのWebhookに動画URL・タイトル・説明・公開設定を送信
6. Redisに送信済み状態を保存して二重送信を防ぐ
7. Makeシナリオで動画を取得し、YouTubeへ公開アップロード

## 1. 動画ファイルを用意

動画をHTTPSで直接ダウンロードできる場所に置きます。 `VIDEO_URL` はログイン不要でファイルを取得できるURLにしてください。URLを知っている人が動画を見られる可能性があるため、公開しても問題ない動画だけを置いてください。

## 2. Makeシナリオを作成

Makeで新しいScenarioを作り、次の順にモジュールを配置します。

1. **Webhooks → Custom webhook** を追加し、Webhook URLをコピー
2. **HTTP → Download a file** を追加し、URLにWebhookから受け取った `video.url` を指定
3. **YouTube → Upload a Video** を追加
4. YouTubeアカウントをMakeの画面から接続（通常の接続画面からGoogleでログイン。Advanced settingsの独自Client ID/Secretは設定しない）
5. ファイルデータにHTTPモジュールのDataを指定
6. タイトルに `video.title`、説明に `video.description` を指定
7. 公開範囲をPublicに設定
8. Makeのエラー時の再試行・Incomplete executionsを有効化
9. 必要ならMake Data Store等で `eventId` の重複処理を防止

MakeのYouTube接続で「Upload a Video」が表示されない場合、この方式では自動公開を完了できません。Google Cloud Consoleを使わない条件のまま、別の対応可能な投稿サービスが必要です。

## 3. Upstash Redisを用意

UpstashでRedisデータベースを作り、REST URLとREST Tokenを控えます。Renderの環境変数に登録します。

- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

## 4. GitHubへアップロード

このZIPを展開し、中身をGitHubの新しいリポジトリへアップロードします。

## 5. Render Cronを作成

RenderでNew → Cron Jobを選び、GitHubリポジトリを接続します。

- Build Command: `npm install`
- Start Command: `npm run check`
- Schedule: `*/5 * * * *`

`render.yaml` を使う場合はBlueprintとして作成しても構いません。

以下の環境変数をRenderに設定してください。

| 変数 | 内容 |
|---|---|
| `TARGET_SUBSCRIBERS` | `90` |
| `YOUTUBE_CHANNEL_URL` | チャンネルの公開URL |
| `MAKE_WEBHOOK_URL` | MakeのCustom webhook URL |
| `VIDEO_URL` | 動画の直接ダウンロードURL |
| `VIDEO_TITLE` | 投稿タイトル |
| `VIDEO_DESCRIPTION` | 投稿説明 |
| `VIDEO_TAGS` | カンマ区切りタグ |
| `UPSTASH_REDIS_REST_URL` | Upstash REST URL |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST Token |

## 6. 最初はテストモードで確認

本番前に `src/check.js` のWebhook送信箇所を一時的にテスト用Webhookへ向け、登録者数取得とペイロード内容を確認してください。Make側の公開設定は、テスト完了まで非公開または限定公開にしてください。

## 投稿済み状態をリセットする

90人達成後に再度使う場合は、Upstash Redisで次のキーを削除します。

`youtube:auto-poster:90:dispatched`

ただし、誤操作で同じ動画が再投稿されないよう、リセットは慎重に行ってください。

## トラブルシューティング

- 登録者数が取得できない: YouTubeのチャンネルURLが正しいか、ページの表示が公開されているか確認。
- Makeに送れない: Webhook URLとMake ScenarioのON状態を確認。
- 二重投稿が心配: Redisの送信済みキーを削除しない。
- 動画が投稿されない: Makeの実行履歴でHTTP DownloadとYouTube Uploadのエラーを確認。
- 投稿が途中で失敗: Make側のIncomplete executions/自動再試行を確認。Render側はWebhook受付成功後に送信済みとして記録するため、Make側の再試行設定が重要です。
