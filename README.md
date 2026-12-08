# 個人用 SQL 学習サイト

ブラウザだけで PostgreSQL 方言の SQL を練習する静的サイトです。サーバは使いません。実行エンジンは PGlite（Wasm の PostgreSQL）を `public/vendor/pglite/` に同梱しています。

PGlite の版: **0.6.3**（`npm pack @electric-sql/pglite@0.6.3` からコピー。CDN は使いません）

## ローカルで開く

`file://` では Wasm と `problems.json` が読めません。HTTP で開きます。

```powershell
cd public
python -m http.server 8080
```

ブラウザで `http://localhost:8080/` を開く。

確認スクリプト（任意）:

```powershell
node scripts/smoke_pglite.mjs
node scripts/verify_problems.mjs
```

## できること

- オリジナル 5 問（章番号つき）。演習は実行のたびに表を初期化する
- **SQL実験室**: 問題なし。`CREATE TABLE` で表を作れる。作った表は次の実行でも残る（ページを閉じると消える）
- UPDATE / INSERT / DELETE の回数制限なし
- PostgreSQL の `OFFSET … FETCH` が通る

## 入れないもの

- 本の掲載コード・家計簿の公式 INSERT
- 広告・お布施・問い合わせの本番リンク
- Render 上の PostgreSQL サーバ

問題データは `public/problems.json` です。後から問を足せます。超級は空のままです。

## Cloudflare Pages（まだ push しない）

承認後に GitHub へ push してから、Pages を次でつなぎます。

1. GitHub にこのリポジトリを置く（`.cursor/` と `AGENTS.md` と `doc/ai/` は `.gitignore` 済み）
2. Cloudflare Dashboard → Workers & Pages → Connect to Git
3. Build command: （空）
4. Build output directory: `public`
5. 公開 URL を Documents の `dev-projects-manifest.json` の `deploy.url` に記録する

## 構成

```
public/
├── index.html
├── styles.css
├── app.js
├── sql-engine.js
├── problems.json
└── vendor/pglite/   # PGlite 0.6.3
```
