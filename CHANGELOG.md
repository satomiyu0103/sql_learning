# Changelog

本ファイルは [Keep a Changelog](https://keepachangelog.com/ja/1.0.0/) 形式。公開 GitHub に含める。

## [Unreleased]

### Fixed

- デプロイ前チェック: 必須文書のパスを、このリポジトリに実在するファイルへ直す

### Added

- デプロイ前チェック: `pre_deploy_check.py` から問題検証を実行し、`problem_id` の重複を止める
- SQL実験室: ファミレス・電子書籍・会社の練習用表を選んで入れられる（初期は空。問題より行が多い。`playground-worlds.json`）
- 問題集: 初級〜超級 44 問（出題順に並べ替え。既存 q1〜q5 の ID は維持）
- 正解判定: 結果表に加え、実行後の全表（INSERT / UPDATE / DELETE）と表・VIEW・索引の定義（CREATE / ALTER）でも比べる

- サイトアイコン: `public/icons/` に paper / outline / deep の3絵柄を登録し、`scripts/set_site_icon.py` で切替できる
- favicon: タブ・ブックマーク用に DB＋パズルのサイトアイコンを追加
- 実験室の予約語: BEGIN / COMMIT / ROLLBACK と分離レベル、ALTER の ADD COLUMN / DROP COLUMN などをチップと色分けに足した
- SQL実験室: BEGIN の失敗は自動で ROLLBACK し、確定後は「直前の表に戻す」で実行前に戻せる
- SQLエディタ: COUNT / SUM などの関数は、CHAR と同じく予測変換・チップで `()` まで出す
- SQLエディタ: `(` を打つと対の `)` を入れる。空の `()` の間の Backspace は両方消す

- SQLエディタ: COUNT などの関数を予約語と別の金色にする（Issue #28）

- SQL 演習画面: Drive 試作品の UI を移植し、実行エンジンを PGlite 0.6.3（ブラウザ内 PostgreSQL）へ差し替え
- オリジナル 5 問: `problems.json`（本の公式データは含まない）
- SQL実験室: 問題と無関係に CREATE TABLE でき、作った表は次の実行でも残る
- ローカル確認: `scripts/smoke_pglite.mjs` と `scripts/verify_problems.mjs`
- Cloudflare Pages 公開: https://sql-learning.pages.dev/（GitHub `satomiyu0103/sql_learning` の `master`）
- SQLエディタ: 予約語・型・AS の別名の色分け、対になる括弧の強調、整形ボタン、実行履歴、問題ごとの下書き自動保存
- ショートカット: Ctrl+Enter（Mac は Command+Enter）で実行、Ctrl+/ でコメント付け外し、複数行の Tab / Shift+Tab で字下げ
- テーブル情報: 列名の下に integer / text などのデータ型を表示
- 実験室テーブル情報: 表と VIEW を並べ、索引が付いている列のヘッダに `index` と出す
- 実験室の予約語: HAVING / NOT / IN / LIKE / CASE など不足語を足し、操作・条件・論理・比較・定義・制御・型のスイッチで隠せる
- 実験室の予約語: REFERENCES / CHECK を定義・制御グループに足し、予測変換の候補と色分けの対象にも入れた（Issue #15 / #19）
- 実験室の予約語: 関数グループ（ROUND / COUNT / SUM など）と LIMIT / UNION / LEFT JOIN をチップと色分けに足した
- SQLエディタ: 範囲を選んだ状態で `'` や `"` を押すと、その文字を引用符で囲む（Issue #14）
- SQLエディタ: 行頭の字下げを 4 文字ごとに色分けする（Issue #17。中点は残す）
- SQLエディタ: 行頭のスペースを半角中点で見せる（Issue #18。入力はスペースのまま）
- SQLエディタ: 入れ子の括弧を深さごとに色分けする。対になる括弧の背景強調はそのまま
- SQL実験室: 作った表の列名もチップと予測変換の候補に出す
- SQL実験室: 「AI用に出力」に表・VIEW ごとの列名・型・主な制約と先頭3行を載せる
- SQLエディタ: 引用符囲みの 2 回目で外す（Issue #20）
- SQLエディタ: Ctrl+Z / Ctrl+Y（Ctrl+Shift+Z）で入力を行き来する（Issue #24）
- SQL実験室: JOIN の `AS E` や `employees E` のあと、`E.列名` を予測変換する（Issue #26）

### Changed

- SQLエディタ: 整形ボタンを自前の改行処理から sql-formatter 15.10.0（PostgreSQL・字下げ 4）へ差し替え

- サイト名: 「試して覚えるSQL」。見出しの下は「パズルのようにスマホで学べるSQL入門サイト」
- 実験室カード: 見出し「SQLエディタで遊ぶ」、説明「自分で表を作って、好きな SQL を試せます。」
- 実験室のページ見出し: 「自由に SQL を試せます」を「SQL実験室」に戻す
- テーブル情報: 表が無いときの案内文に左右の余白を付ける
- JS 読み込み: `app.js` と `sql-engine.js` に `?v=20261212-indent` を付け、ブラウザが古い判定コードを使い続けないようにする
- 問題 Q2: カフェの `menus` を架空ファミレスの `menu_items`（分類・辛さ・ランチ限定列つき）に差し替え

- 実験室ヘッダ: 「問題はありません」をやめ、バッジ「実験室」と「自由に SQL を試せます」にする
- 上部ボタン: 幅が狭いときは折りたたまず 2 段に並べて全部見せる
- 字下げ: Tab と整形をスペース 4 個にし、Enter で前の行の字下げを引き継ぐ
- 列の型表示: PostgreSQL の `character` ではなく、CREATE TABLE で書いた `CHAR(8)` / `VARCHAR(999)` を出す
- 実験室の予約語チップ: 読む（SELECT）→書く→作る→型の順にする。予測変換の候補順も同じ配列に合わせる
- 実験室の予約語: 「グループのスイッチで…（試用）」の説明文を外す
- 実行結果の表: 高さ 220px 固定をやめ、結果タブの空きの大半まで広げる
- 型の予測変換: 後ろに空白を付けない。CHAR / VARCHAR / NUMERIC / DECIMAL は `()` まで出し、カーソルは括弧の中（Issue #16）
- 履歴セレクト: 表記を「入力履歴」に固定する（Issue #25）
- 予測変換: Enter は改行、Tab だけ候補を入れる（Issue #27）
- 実験室の表名: CREATE で書いた大文字・小文字の表記をタブと予測変換に出す（Issue #23）
- キーワード帯: 列名・表名を演算子・記号のすぐ上（予約語の右列）に出す

### Fixed

- SQL実験室: `BEGIN` のあとエラーになると、テーブル情報も次の SQL も触れなくなる状態を、自動 ROLLBACK で解除する

- 日付セル: `Date` を曜日つきの長い表記にせず `2018-04-05` の形で出す
- SQLエディタ: 下書きを戻したあと、色分けを input 待ちにせず自分で重ね描きする
- SQLエディタ: 改行時はカーソルより左の行頭空白だけを次行へコピーする（Issue #21）
- テーブル表示: CHAR の `0001` を数値 `1` にせず、入力どおり出す（Issue #22）
- SQLエディタ: 予測変換の ↑↓ が keyup で先頭候補に戻らないようにする
- 実験室の予約語: VARCHAR / CHAR / DATE などの型をチップと予測変換に足す

