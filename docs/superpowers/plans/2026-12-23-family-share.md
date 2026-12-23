# 身内シェア Implementation Plan

> **For agentic workers:** implement task-by-task with superpowers:executing-plans.

**Goal:** 招待された身内だけが使え、送ったものが24時間で消えるファイル・動画共有アプリ。
**Architecture:** 1つのCloudflare Workerが `/api/*` と静的画面を配信。D1に会員・招待・投稿、R2に本体。cronが期限切れを削除。
**Tech Stack:** TypeScript, Workers, D1, R2, vitest + @cloudflare/vitest-plugin, 素のHTML/CSS/JS
**Spec:** docs/superpowers/specs/2026-12-23-family-share-design.md

## Global Constraints
- 1ファイル最大500MB、分割10MB、保存合計9GB、期限24時間、招待7日・1回限り。
- 未完了アップロードは6時間で破棄。画面は日本語。トークンはSHA-256ハッシュのみ保存。

## Review Focus
1. 動画の途中再生(Range) → 206と正しい範囲を返す。
2. HTML/SVGを送られた → 画面内で実行されず必ずダウンロード。
3. 同じ招待リンクを2人が使う → 2人目は拒否。
4. 日本語・記号入りファイル名 → 元の名前で保存できる。
5. アップロードが途中で止まる → 一覧に出ず、後で掃除される。

## Tasks
- [x] **1. 会員** `src/auth.ts`, `migrations/0001_init.sql`, `test/auth.test.ts`
  - `POST /api/setup {code,name}` `POST /api/join {token,name}` `GET /api/me` `POST /api/logout`
  - 管理者のみ: `GET /api/members` `DELETE /api/members/:id` `POST /api/invites` → `{url}`
- [x] **2. 投稿** `src/items.ts`, `test/items.test.ts`
  - `GET /api/items` → `{now, items}`; `POST /api/items {name,type,size}` → `{id,partSize,partCount}`
  - `PUT /api/items/:id/parts/:n`; `POST /api/items/:id/complete`; `DELETE /api/items/:id` (本人のみ)
  - `GET /api/items/:id/file[?download=1]`; `purgeExpired(env): Promise<number>` をcronから呼ぶ
- [x] **3. 画面** `public/` : 参加、一覧、送信(進み具合・中止・再試行)、メンバー管理
- [x] **4. 実ブラウザ確認とREADME(後日の設定手順)**

Verify: `npm run check && npm test`
