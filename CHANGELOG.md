# Changelog

本ファイルは [Keep a Changelog](https://keepachangelog.com/ja/1.0.0/) 形式。公開 GitHub に含める。

## [Unreleased]

### Added

- SQL 演習画面: Drive 試作品の UI を移植し、実行エンジンを PGlite 0.6.3（ブラウザ内 PostgreSQL）へ差し替え
- オリジナル 5 問: `problems.json`（本の公式データは含まない）
- SQL実験室: 問題と無関係に CREATE TABLE でき、作った表は次の実行でも残る
- ローカル確認: `scripts/smoke_pglite.mjs` と `scripts/verify_problems.mjs`
- Cloudflare Pages 公開: https://sql-learning.pages.dev/（GitHub `satomiyu0103/sql_learning` の `master`）

