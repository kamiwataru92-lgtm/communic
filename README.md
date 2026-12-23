# 身内シェア (communic)

招待した身内だけが使える、ファイル・写真・動画の共有アプリ。送ったものは24時間で消えます。

- 1つ500MBまで、全体で9GBまで（Cloudflare R2の無料枠に収めるため）
- 招待リンクは1人1回限り、7日間有効
- 送った本人は、24時間を待たずに消せる

相手が保存・画面録画したものは消せません。動画は変換しないので、機種によってはアプリ内で再生できず「保存」だけになる形式があります（iPhoneの高効率形式など）。

## 公開する（最初の1回）

Node.js 22以上と、Cloudflareのアカウントが必要です。R2を使うには、ダッシュボードで支払い方法の登録が必要です。

```sh
npm ci
npx wrangler login
npx wrangler d1 create communic-db        # 表示された database_id を wrangler.jsonc に書く
npx wrangler r2 bucket create communic-files
npm run deploy                            # 公開先のURLが表示される
npx wrangler secret put SETUP_CODE        # 管理者用の合言葉。16文字以上の推測できないもの
```

1. `公開先のURL/#setup` を開き、合言葉と名前を入れると管理者になります。
2. 右上の自分の名前から「招待リンクを作る」で、1人に1つずつリンクを送ります。

合言葉は、管理者が端末を替えたときの再ログインにも使います。なくさず、人に教えないでください。
2回目からの公開は `npm run deploy` だけです。

## 手元で動かす

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run dev      # http://localhost:8787/#setup （合言葉は .dev.vars の中）
npm test
npm run check    # 型の確認
```

設計は [docs/superpowers/specs](docs/superpowers/specs/2026-12-23-family-share-design.md) にあります。
