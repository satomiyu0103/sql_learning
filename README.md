# 試して覚えるSQL

ブラウザだけで PostgreSQL 方言の SQL を練習する静的サイトです。サーバは使いません。実行エンジンは PGlite（Wasm の PostgreSQL）を `public/vendor/pglite/` に同梱しています。

PGlite の版: **0.6.3**（`npm pack @electric-sql/pglite@0.6.3` からコピー。CDN は使いません）

SQL の整形は **sql-formatter 15.10.0**（`npm pack sql-formatter@15.10.0` の `dist/sql-formatter.min.js`。PostgreSQL 方言。CDN は使いません）

## ローカルで開く

`file://` では Wasm と `problems.json` が読めません。HTTP で開きます。

```powershell
cd public
python -m http.server 8080
```

ブラウザで `http://localhost:8080/` を開く。

公開前（GitHub へ push する前）に次を実行します。問題データの検証も含みます。

```powershell
python scripts/pre_deploy_check.py
```

PGlite や実行エンジンを触ったときだけ、任意で:

```powershell
node scripts/smoke_pglite.mjs
```

## できること

- オリジナル 44 問（初級〜超級）。演習は実行のたびに表を初期化する
- **SQL実験室**: 問題なし。`CREATE TABLE` で表を作れる。作った表は次の実行でも残る（ページを閉じると消える）
- UPDATE / INSERT / DELETE の回数制限なし
- PostgreSQL の `OFFSET … FETCH` が通る

## 入れないもの

- 本の掲載コード・家計簿の公式 INSERT
- 広告・お布施・問い合わせの本番リンク
- Render 上の PostgreSQL サーバ

問題データは `public/problems.json` です。ランクの出題順は [doc/agent/問題集_要件・設計.md](doc/agent/問題集_要件・設計.md) にあります。`problem_id` は新規の問にだけ付けます。既存の id の付け替え・削除はしません（進捗の保存に使っています）。

## 公開 URL

- サイト: https://sql-learning.pages.dev/
- GitHub: https://github.com/satomiyu0103/sql_learning

Cloudflare Pages は GitHub `master` とつながっています。Build command は空、出力は `public` です。`.cursor/` と `AGENTS.md` と `doc/ai/` は `.gitignore` 済みです。

## 構成

```
public/
├── index.html
├── styles.css
├── app.js
├── sql-engine.js
├── problems.json
├── vendor/pglite/         # PGlite 0.6.3
└── vendor/sql-formatter/  # sql-formatter 15.10.0（整形ボタン）
```
