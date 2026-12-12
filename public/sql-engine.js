/**
 * ブラウザ内 PostgreSQL（PGlite）で SQL を実行する。
 *
 * 含まれるもの:
 * - 共有エンジンの起動と、問題実行ごとの public スキーマ初期化
 * - 問題 JSON の CREATE / INSERT 適用
 * - 利用者 SQL の実行と、模範解答との比較（結果表 / 実行後の全表 / 表・VIEW・索引の定義）
 * - SQL実験室用の playground スキーマ（作った表は次の実行でも残る。練習用の世界の表を入れられる）
 * - 実験室の BEGIN 失敗時の自動 ROLLBACK と、実行前スナップショットからの復元
 * - 実験室の列名とデータ型の対応（information_schema）
 * - 実験室の表・VIEW 一覧と、索引が付いている列の対応
 * - 実験室の AI 用カタログ（列・型・制約・先頭数行）
 *
 * 処理の流れ:
 * 1. PGlite を 1 回だけ起動する
 * 2. 問題は実行のたび public を作り直して表を入れる
 * 3. 実験室は playground スキーマへ書き、問題の初期化では消さない
 * 4. SQL を走らせ、列名と行の配列を返す
 */

import { PGlite } from "./vendor/pglite/index.js";

let sharedDatabase = null;
let engineReady = false;
let engineLoadError = null;

/**
 * PGlite を起動する。2回目以降は同じインスタンスを返す。
 *
 * 受け取る: なし
 * 返す: 共有の PGlite
 * 処理の流れ:
 * 1. すでに起動済みならそれを返す
 * 2. まだなら new PGlite() して待つ
 */
export async function startSqlEngine() {
  // すでに起動できているときは作り直さない（Wasm の読み込みが重いため）
  if (sharedDatabase) {
    return sharedDatabase;
  }
  try {
    sharedDatabase = new PGlite();
    // waitReady がある版では Wasm の起動完了を待つ。無い版は最初の query で待つ
    if (sharedDatabase.waitReady) {
      await sharedDatabase.waitReady;
    }
    engineReady = true;
    engineLoadError = null;
    return sharedDatabase;
  } catch (loadError) {
    // 失敗時: Wasm が読めない・ブラウザ非対応など。画面側でメッセージを出す
    engineLoadError = loadError;
    engineReady = false;
    throw loadError;
  }
}

/**
 * エンジンが使えるか。
 *
 * 受け取る: なし
 * 返す: { ready, errorMessage }
 */
export function getEngineStatus() {
  let errorMessage = "";
  if (engineLoadError) {
    errorMessage = String(engineLoadError.message || engineLoadError);
  }
  return { ready: engineReady, errorMessage };
}

/**
 * 実行のたびに空のデータベースにする。壊した表が次の実行に残らないようにする。
 *
 * 受け取る: なし
 * 返す: 初期化済みの PGlite
 * 処理の流れ:
 * 1. エンジンを起動する
 * 2. public スキーマを捨てて作り直す
 */
export async function resetDatabase() {
  const database = await startSqlEngine();
  // 実験室の BEGIN が残っていると、問題の DROP / INSERT も中断エラーになる
  await forceRollbackPlaygroundTransaction(database);
  // 実験室で search_path が playground のまま残っていると、問題の INSERT が別スキーマへ行く
  await database.exec("SET search_path TO public;");
  await database.exec("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  return database;
}

const PLAYGROUND_SCHEMA_NAME = "playground";
const PLAYGROUND_SAFETY_SCHEMA_NAME = "playground_safety";
let playgroundTransactionOpen = false;
let playgroundSafetySnapshotReady = false;

/**
 * 表名を SQL 識別子として安全に引用する。英数字と _ 以外は拒否する。
 *
 * 受け取る: rawTableName
 * 返す: 二重引用符で囲んだ識別子
 */
export function quoteSafeTableName(rawTableName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawTableName)) {
    throw new Error("表名が使えません: " + rawTableName);
  }
  return '"' + rawTableName.replace(/"/g, '""') + '"';
}

/**
 * 失敗して止まったトランザクションなら ROLLBACK する。
 *
 * 受け取る: database
 * 返す: 取り消したとき true
 */
async function rollbackAbortedPlaygroundTransaction(database) {
  try {
    await database.query("SELECT 1 AS probe_ok");
    return false;
  } catch (probeError) {
    const errorText = String(probeError.message || probeError);
    // 中断中だけ ROLLBACK する。開いたままの BEGIN は練習用に残す
    if (
      !/current transaction is aborted/i.test(errorText) &&
      !/in failed sql transaction/i.test(errorText)
    ) {
      throw probeError;
    }
    await database.exec("ROLLBACK;");
    playgroundTransactionOpen = false;
    return true;
  }
}

/**
 * 開いているトランザクションを ROLLBACK する。無いときは警告だけなので無視する。
 *
 * 受け取る: database
 * 返す: なし
 */
async function forceRollbackPlaygroundTransaction(database) {
  try {
    await database.exec("ROLLBACK;");
  } catch (rollbackError) {
    // トランザクションが無いときの警告は無視する
  }
  playgroundTransactionOpen = false;
}

/**
 * 表を変える・トランザクションを触る SQL なら true。SELECT だけの実行ではスナップショットを上書きしない。
 *
 * 受け取る: sqlText
 * 返す: true / false
 */
function sqlMayChangePlayground(sqlText) {
  const upperText = String(sqlText || "").toUpperCase();
  return /\b(BEGIN|COMMIT|ROLLBACK|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|MERGE|SAVEPOINT)\b/.test(
    upperText
  );
}

/**
 * SQL 文から BEGIN / COMMIT / ROLLBACK を見て、実験室がトランザクション中かを更新する。
 *
 * 受け取る: sqlText
 * 返す: なし
 */
function updatePlaygroundTransactionOpenFromSql(sqlText) {
  const statementList = String(sqlText || "")
    .split(";")
    .map((statementText) => statementText.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").trim().toUpperCase())
    .filter((statementText) => statementText.length > 0);
  // 各文の先頭を見て、トランザクションの開閉を更新する
  statementList.forEach((statementText) => {
    // BEGIN と START TRANSACTION でトランザクション開始
    if (
      statementText === "BEGIN" ||
      statementText.startsWith("BEGIN ") ||
      statementText === "START TRANSACTION" ||
      statementText.startsWith("START TRANSACTION")
    ) {
      playgroundTransactionOpen = true;
      return;
    }
    // COMMIT / ROLLBACK / 単独の END で閉じる（CASE の END は文全体が END にならない）
    if (
      statementText === "COMMIT" ||
      statementText.startsWith("COMMIT ") ||
      statementText === "ROLLBACK" ||
      statementText.startsWith("ROLLBACK ") ||
      statementText === "END"
    ) {
      playgroundTransactionOpen = false;
    }
  });
}

/**
 * 書き込みのあと xid が付いていれば、トランザクション中とみなす。
 *
 * 受け取る: database
 * 返す: なし
 */
async function markPlaygroundTransactionOpenFromXid(database) {
  try {
    const xidResult = await database.query(
      "SELECT pg_current_xact_id_if_assigned() IS NOT NULL AS in_tx"
    );
    const firstRow = (xidResult.rows || [])[0];
    // 書き込み済みのトランザクションだけ xid が付く
    if (firstRow && firstRow.in_tx) {
      playgroundTransactionOpen = true;
    }
  } catch (xidError) {
    // xid が読めなくても、SQL 文から付けた旗はそのまま使う
  }
}

/**
 * from スキーマの表と VIEW を to スキーマへコピーする。
 *
 * 受け取る: database、fromSchemaName、toSchemaName
 * 返す: なし
 * 処理の流れ:
 * 1. 行き先スキーマを作り直す
 * 2. 表は LIKE で形をコピーしてから行を入れる
 * 3. VIEW は定義文をコピーする
 */
async function cloneNamedSchema(database, fromSchemaName, toSchemaName) {
  await database.exec(
    "DROP SCHEMA IF EXISTS " + toSchemaName + " CASCADE; CREATE SCHEMA " + toSchemaName + ";"
  );
  const tableResult = await database.query(
    "SELECT table_name, table_type FROM information_schema.tables " +
      "WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW') " +
      "ORDER BY CASE WHEN table_type = 'BASE TABLE' THEN 0 ELSE 1 END, table_name",
    [fromSchemaName]
  );
  const rowList = tableResult.rows || [];
  // 各表と VIEW について、行き先スキーマへコピーする
  for (let rowIndex = 0; rowIndex < rowList.length; rowIndex += 1) {
    const tableRow = rowList[rowIndex];
    const quotedName = quoteSafeTableName(tableRow.table_name);
    const fromName = fromSchemaName + "." + quotedName;
    const toName = toSchemaName + "." + quotedName;
    // VIEW は定義をそのままコピーする
    if (tableRow.table_type === "VIEW") {
      const viewResult = await database.query("SELECT pg_get_viewdef(($1::text || '.' || $2::text)::regclass, true) AS view_sql", [
        fromSchemaName,
        tableRow.table_name,
      ]);
      const viewSql = viewResult.rows && viewResult.rows[0] ? viewResult.rows[0].view_sql : "";
      // 定義が取れた VIEW だけ作る
      if (viewSql) {
        await database.exec("CREATE VIEW " + toName + " AS " + viewSql);
      }
      continue;
    }
    try {
      await database.exec("CREATE TABLE " + toName + " (LIKE " + fromName + " INCLUDING ALL);");
    } catch (likeError) {
      // 制約コピーに失敗したときは、列と行だけコピーする
      await database.exec("CREATE TABLE " + toName + " AS TABLE " + fromName + " WITH NO DATA;");
    }
    await database.exec("INSERT INTO " + toName + " SELECT * FROM " + fromName + ";");
  }
}

/**
 * 実験室のいまの表を、取り消し用スキーマへ保存する。
 *
 * 受け取る: database
 * 返す: なし
 */
async function snapshotPlaygroundToSafety(database) {
  await cloneNamedSchema(database, PLAYGROUND_SCHEMA_NAME, PLAYGROUND_SAFETY_SCHEMA_NAME);
  playgroundSafetySnapshotReady = true;
}

/**
 * 実験室用スキーマを用意し、search_path をそこへ向ける。
 *
 * 受け取る: なし
 * 返す: PGlite
 * 処理の流れ:
 * 1. エンジンを起動する
 * 2. playground スキーマが無ければ作る
 * 3. 以降の SQL が playground に当たるよう search_path を替える
 */
export async function ensurePlaygroundSchema() {
  const database = await startSqlEngine();
  await rollbackAbortedPlaygroundTransaction(database);
  await database.exec(
    "CREATE SCHEMA IF NOT EXISTS " + PLAYGROUND_SCHEMA_NAME + "; SET search_path TO " + PLAYGROUND_SCHEMA_NAME + ";"
  );
  return database;
}

// 世界 JSON の表名は英数字と _ だけ許可する（DROP / CREATE にそのまま載せるため）
const PLAYGROUND_TABLE_NAME_RE = /^[a-z_][a-z0-9_]*$/i;

/**
 * 実験室へ、選んだ世界の表を入れる。同じ名前の表だけ作り直す。
 *
 * 受け取る: tableMap（世界 JSON の tables）
 * 返す: なし
 * 処理の流れ:
 * 1. 実験室スキーマを用意し、途中のトランザクションを閉じる
 * 2. いまの表を「直前の表に戻す」用にコピーする
 * 3. 世界の表を後ろから DROP する（注文明細など、先に消す必要がある表から）
 * 4. CREATE と INSERT で入れ直す
 */
export async function loadPlaygroundWorldTables(tableMap) {
  const safeTableMap = tableMap || {};
  const tableNameList = Object.keys(safeTableMap);
  const database = await ensurePlaygroundSchema();
  await forceRollbackPlaygroundTransaction(database);
  try {
    await snapshotPlaygroundToSafety(database);
  } catch (snapshotError) {
    playgroundSafetySnapshotReady = false;
  }
  // 子の表（後ろに書いたもの）から消す。CREATE は親から行う
  for (let tableIndex = tableNameList.length - 1; tableIndex >= 0; tableIndex -= 1) {
    const tableName = tableNameList[tableIndex];
    // 表名に記号が入っていると DROP 文が壊れるので中止する
    if (!PLAYGROUND_TABLE_NAME_RE.test(tableName)) {
      throw new Error("表の名前が使えないので、練習用の表を入れられませんでした。");
    }
    await database.exec("DROP TABLE IF EXISTS " + tableName + " CASCADE;");
  }
  await applyTableDefinitions(database, safeTableMap);
}

/**
 * 実験室の表を全部消して空のスキーマに戻す。
 *
 * 受け取る: なし
 * 返す: なし
 */
export async function resetPlaygroundSchema() {
  const database = await startSqlEngine();
  await forceRollbackPlaygroundTransaction(database);
  await database.exec(
    "DROP SCHEMA IF EXISTS " +
      PLAYGROUND_SAFETY_SCHEMA_NAME +
      " CASCADE; DROP SCHEMA IF EXISTS " +
      PLAYGROUND_SCHEMA_NAME +
      " CASCADE; CREATE SCHEMA " +
      PLAYGROUND_SCHEMA_NAME +
      "; SET search_path TO " +
      PLAYGROUND_SCHEMA_NAME +
      ";"
  );
  playgroundSafetySnapshotReady = false;
}

/**
 * 実験室で SQL を実行する。表は消さない。
 *
 * 受け取る: sqlText
 * 返す: runSqlText の形 + transactionOpen
 * 処理の流れ:
 * 1. 中断したトランザクションがあれば ROLLBACK する
 * 2. トランザクション外なら、取り消し用に表をコピーする
 * 3. 利用者 SQL を実行する
 * 4. 失敗したら ROLLBACK して、表を触れる状態に戻す
 */
export async function runPlaygroundSqlText(sqlText) {
  const database = await ensurePlaygroundSchema();
  const recoveredAborted = await rollbackAbortedPlaygroundTransaction(database);
  // トランザクションの外で、表が変わりうる SQL のときだけスナップショットを取る
  if (!playgroundTransactionOpen && sqlMayChangePlayground(sqlText)) {
    try {
      await snapshotPlaygroundToSafety(database);
    } catch (snapshotError) {
      playgroundSafetySnapshotReady = false;
    }
  }
  try {
    const runResult = await runSqlText(database, sqlText);
    updatePlaygroundTransactionOpenFromSql(sqlText);
    await markPlaygroundTransactionOpenFromXid(database);
    return { ...runResult, transactionOpen: playgroundTransactionOpen, recoveredAborted };
  } catch (runError) {
    // 失敗時: 中断したトランザクションを閉じ、次の実行とテーブル情報を通す
    await forceRollbackPlaygroundTransaction(database);
    const messageText = String(runError.message || runError);
    const wrappedError = new Error(
      messageText + " 失敗したトランザクションは取り消しました。表は実行前のままです。"
    );
    wrappedError.didRollback = true;
    throw wrappedError;
  }
}

/**
 * 実験室がトランザクション中か。
 *
 * 受け取る: なし
 * 返す: true / false
 */
export function isPlaygroundTransactionOpen() {
  return playgroundTransactionOpen;
}

/**
 * 直前の実行を取り消せるスナップショットがあるか。
 *
 * 受け取る: なし
 * 返す: true / false
 */
export function hasPlaygroundSafetySnapshot() {
  return playgroundSafetySnapshotReady;
}

/**
 * 実験室の開いているトランザクションを COMMIT する。
 *
 * 受け取る: なし
 * 返す: runPlaygroundSqlText と同じ形
 */
export async function commitPlaygroundOpenTransaction() {
  return runPlaygroundSqlText("COMMIT;");
}

/**
 * 実験室の開いているトランザクションを ROLLBACK する。
 *
 * 受け取る: なし
 * 返す: runPlaygroundSqlText と同じ形
 */
export async function rollbackPlaygroundOpenTransaction() {
  return runPlaygroundSqlText("ROLLBACK;");
}

/**
 * 直前の実行の前の表に戻す。開いているトランザクションも閉じる。
 *
 * 受け取る: なし
 * 返す: なし
 */
export async function restorePlaygroundLastRun() {
  const database = await startSqlEngine();
  await forceRollbackPlaygroundTransaction(database);
  // スナップショットが無いときは空の実験室に戻す
  if (!playgroundSafetySnapshotReady) {
    await resetPlaygroundSchema();
    return;
  }
  await cloneNamedSchema(database, PLAYGROUND_SAFETY_SCHEMA_NAME, PLAYGROUND_SCHEMA_NAME);
  await database.exec("SET search_path TO " + PLAYGROUND_SCHEMA_NAME + ";");
  playgroundSafetySnapshotReady = false;
}

/**
 * 実験室にある表と VIEW の一覧を取る。
 *
 * 受け取る: なし
 * 返す: { objectName, objectKind } の配列。objectKind は table または view
 * 処理の流れ:
 * 1. information_schema.tables から BASE TABLE と VIEW を読む
 * 2. 表を先に、VIEW を後に並べる
 */
export async function listPlaygroundObjectList() {
  const database = await ensurePlaygroundSchema();
  const queryResult = await database.query(
    "SELECT table_name, table_type FROM information_schema.tables " +
      "WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW') " +
      "ORDER BY CASE WHEN table_type = 'BASE TABLE' THEN 0 ELSE 1 END, table_name",
    [PLAYGROUND_SCHEMA_NAME]
  );
  const objectList = [];
  const rowObjectList = queryResult.rows || [];
  // 各行を画面用の objectKind に直す
  rowObjectList.forEach((rowObject) => {
    objectList.push({
      objectName: rowObject.table_name,
      objectKind: rowObject.table_type === "VIEW" ? "view" : "table",
    });
  });
  return objectList;
}

/**
 * 実験室にある表の名前一覧を取る（キーワード候補用）。
 *
 * 受け取る: なし
 * 返す: 表名と VIEW 名の配列
 */
export async function listPlaygroundTableNameList() {
  const objectList = await listPlaygroundObjectList();
  return objectList.map((objectItem) => objectItem.objectName);
}

/**
 * 実験室にある表・VIEW の列名を全部取る（予測変換とチップ用）。
 *
 * 受け取る: なし
 * 返す: { tableName, columnName } の配列
 * 処理の流れ:
 * 1. playground スキーマを用意する
 * 2. information_schema.columns から表名と列名を読む
 */
export async function listPlaygroundTableColumnList() {
  const database = await ensurePlaygroundSchema();
  const queryResult = await database.query(
    "SELECT table_name, column_name FROM information_schema.columns " +
      "WHERE table_schema = $1 ORDER BY table_name, ordinal_position",
    [PLAYGROUND_SCHEMA_NAME]
  );
  const tableColumnList = [];
  const rowObjectList = queryResult.rows || [];
  // 各列を、表名と列名の組にして返す
  rowObjectList.forEach((rowObject) => {
    tableColumnList.push({
      tableName: rowObject.table_name,
      columnName: rowObject.column_name,
    });
  });
  return tableColumnList;
}

/**
 * 実験室の 1 表を最大 50 行読む。
 *
 * 受け取る: tableName
 * 返す: flatten した実行結果
 */
export async function readPlaygroundTablePreview(tableName) {
  const database = await ensurePlaygroundSchema();
  const quotedName = quoteSafeTableName(tableName);
  const queryResult = await database.query("SELECT * FROM " + quotedName + " LIMIT 50");
  return flattenQueryResult(queryResult);
}

/**
 * PostgreSQL の型名を、CREATE TABLE でよく書く形に直す。
 *
 * 受け取る: catalogTypeName（character など）、characterLength、numericPrecision、numericScale
 * 返す: CHAR(8) / VARCHAR(999) / DATE などの表示用文字列
 * 処理の流れ:
 * 1. character varying を VARCHAR、character を CHAR にする
 * 2. CHAR / VARCHAR には文字数を付ける
 * 3. NUMERIC / DECIMAL には桁数を付ける（INTEGER の桁数は付けない）
 */
export function formatSqlTypeNameForDisplay(
  catalogTypeName,
  characterLength,
  numericPrecision,
  numericScale
) {
  const lowerTypeName = String(catalogTypeName || "")
    .trim()
    .toLowerCase();
  // 型名が空なら、表示する文字も空にする
  if (!lowerTypeName) {
    return "";
  }
  const typeAliasMap = {
    "character varying": "VARCHAR",
    character: "CHAR",
    varchar: "VARCHAR",
    bpchar: "CHAR",
    char: "CHAR",
    integer: "INTEGER",
    int: "INTEGER",
    int4: "INTEGER",
    bigint: "BIGINT",
    smallint: "SMALLINT",
    text: "TEXT",
    date: "DATE",
    boolean: "BOOLEAN",
    bool: "BOOLEAN",
    "timestamp without time zone": "TIMESTAMP",
    "timestamp with time zone": "TIMESTAMPTZ",
    "time without time zone": "TIME",
    numeric: "NUMERIC",
    decimal: "DECIMAL",
    real: "REAL",
    "double precision": "DOUBLE PRECISION",
  };
  const displayTypeName = typeAliasMap[lowerTypeName] || String(catalogTypeName).trim().toUpperCase();
  const hasCharacterLength =
    characterLength !== null && characterLength !== undefined && characterLength !== "";
  // CHAR / VARCHAR には CREATE TABLE と同じく文字数を付ける
  if (
    hasCharacterLength &&
    (lowerTypeName === "character" ||
      lowerTypeName === "character varying" ||
      lowerTypeName === "varchar" ||
      lowerTypeName === "bpchar" ||
      lowerTypeName === "char")
  ) {
    return displayTypeName + "(" + characterLength + ")";
  }
  const hasNumericPrecision =
    numericPrecision !== null && numericPrecision !== undefined && numericPrecision !== "";
  // NUMERIC / DECIMAL だけ桁数を付ける。INTEGER の 32 などは付けない
  if (hasNumericPrecision && (lowerTypeName === "numeric" || lowerTypeName === "decimal")) {
    const hasNumericScale =
      numericScale !== null && numericScale !== undefined && numericScale !== "" && Number(numericScale) !== 0;
    // 小数桁があるときだけ (10,2) の形にする
    if (hasNumericScale) {
      return displayTypeName + "(" + numericPrecision + "," + numericScale + ")";
    }
    return displayTypeName + "(" + numericPrecision + ")";
  }
  return displayTypeName;
}

/**
 * CREATE TABLE に書いた型名を、画面表示用にそろえる。
 *
 * 受け取る: writtenTypeText（CHAR(8) や varchar(999) など）
 * 返す: CHAR(8) / VARCHAR(999) などの文字列
 */
export function formatWrittenSqlTypeForDisplay(writtenTypeText) {
  const rawText = String(writtenTypeText || "").trim();
  // 空文字は型が無い列として扱う
  if (!rawText) {
    return "";
  }
  const openParenPos = rawText.indexOf("(");
  const typeNamePart = (openParenPos >= 0 ? rawText.slice(0, openParenPos) : rawText).trim();
  const lengthPart = openParenPos >= 0 ? rawText.slice(openParenPos).replace(/\s+/g, "") : "";
  return formatSqlTypeNameForDisplay(typeNamePart, null, null, null) + lengthPart;
}

/**
 * 実験室の 1 表について、列名とデータ型の対応を取る。
 *
 * 受け取る: tableName
 * 返す: { 列名: 型名 } のオブジェクト（型名は CHAR(8) / VARCHAR(999) / DATE など）
 * 処理の流れ:
 * 1. playground スキーマを用意する
 * 2. information_schema.columns から列名と型・文字数を読む
 * 3. CREATE TABLE でよく書く形に直して対応表を返す
 */
export async function readPlaygroundColumnTypeMap(tableName) {
  const database = await ensurePlaygroundSchema();
  const queryResult = await database.query(
    "SELECT column_name, data_type, character_maximum_length, numeric_precision, numeric_scale " +
      "FROM information_schema.columns " +
      "WHERE table_schema = $1 AND table_name = $2 " +
      "ORDER BY ordinal_position",
    [PLAYGROUND_SCHEMA_NAME, tableName]
  );
  const columnTypeMap = {};
  const rowObjectList = queryResult.rows || [];
  // 各列について、画面表示用の型名を対応表へ入れる
  rowObjectList.forEach((rowObject) => {
    columnTypeMap[rowObject.column_name] = formatSqlTypeNameForDisplay(
      rowObject.data_type,
      rowObject.character_maximum_length,
      rowObject.numeric_precision,
      rowObject.numeric_scale
    );
  });
  return columnTypeMap;
}

/**
 * 実験室の 1 表について、索引が付いている列名の集合を取る。
 *
 * 受け取る: tableName
 * 返す: 列名をキーにしたオブジェクト（値が true）。無い列はキー自体が無い
 * 処理の流れ:
 * 1. playground スキーマを用意する
 * 2. pg_catalog からその表の索引列を読む
 * 3. PRIMARY KEY が作る索引も含める
 */
export async function readPlaygroundIndexColumnMap(tableName) {
  const database = await ensurePlaygroundSchema();
  const indexColumnMap = {};
  try {
    const queryResult = await database.query(
      "SELECT a.attname AS column_name " +
        "FROM pg_index indexRow " +
        "JOIN pg_class tableClass ON tableClass.oid = indexRow.indrelid " +
        "JOIN pg_namespace schemaNs ON schemaNs.oid = tableClass.relnamespace " +
        "JOIN pg_attribute a ON a.attrelid = tableClass.oid AND a.attnum = ANY(indexRow.indkey) " +
        "WHERE schemaNs.nspname = $1 AND tableClass.relname = $2 AND a.attnum > 0",
      [PLAYGROUND_SCHEMA_NAME, tableName]
    );
    const rowObjectList = queryResult.rows || [];
    // 索引に含まれる各列を印用の対応表へ入れる
    rowObjectList.forEach((rowObject) => {
      indexColumnMap[rowObject.column_name] = true;
    });
  } catch (indexLookupError) {
    // 索引の照会に失敗したら、印は付けずに空の対応表を返す
    return {};
  }
  return indexColumnMap;
}

const PLAYGROUND_AI_SAMPLE_ROW_LIMIT = 3;

/**
 * PostgreSQL / PGlite の真偽値を、JS の true / false にする。
 *
 * 受け取る: flagValue（true / 't' / 'YES' など）
 * 返す: true / false
 */
function sqlCatalogFlagIsTrue(flagValue) {
  return flagValue === true || flagValue === "t" || flagValue === "true" || flagValue === "YES";
}

/**
 * 実験室の 1 表について、列名・型・NULL 可否を取る。
 *
 * 受け取る: tableName
 * 返す: { columnName, typeName, isNullable } の配列
 */
async function readPlaygroundColumnDetailList(tableName) {
  const database = await ensurePlaygroundSchema();
  const queryResult = await database.query(
    "SELECT column_name, data_type, character_maximum_length, numeric_precision, numeric_scale, is_nullable " +
      "FROM information_schema.columns " +
      "WHERE table_schema = $1 AND table_name = $2 " +
      "ORDER BY ordinal_position",
    [PLAYGROUND_SCHEMA_NAME, tableName]
  );
  const columnDetailList = [];
  const rowObjectList = queryResult.rows || [];
  // 各列を、コピー文で使う型名と NULL 可否にして返す
  rowObjectList.forEach((rowObject) => {
    columnDetailList.push({
      columnName: rowObject.column_name,
      typeName: formatSqlTypeNameForDisplay(
        rowObject.data_type,
        rowObject.character_maximum_length,
        rowObject.numeric_precision,
        rowObject.numeric_scale
      ),
      isNullable: String(rowObject.is_nullable || "").toUpperCase() !== "NO",
    });
  });
  return columnDetailList;
}

/**
 * 実験室の 1 表について、列ごとの PRIMARY KEY / UNIQUE / 索引を取る。
 *
 * 受け取る: tableName
 * 返す: { 列名: { isPrimaryKey, isUnique, isIndexed } }
 */
async function readPlaygroundIndexFlagMap(tableName) {
  const database = await ensurePlaygroundSchema();
  const indexFlagMap = {};
  try {
    const queryResult = await database.query(
      "SELECT a.attname AS column_name, indexRow.indisprimary, indexRow.indisunique " +
        "FROM pg_index indexRow " +
        "JOIN pg_class tableClass ON tableClass.oid = indexRow.indrelid " +
        "JOIN pg_namespace schemaNs ON schemaNs.oid = tableClass.relnamespace " +
        "JOIN pg_attribute a ON a.attrelid = tableClass.oid AND a.attnum = ANY(indexRow.indkey) " +
        "WHERE schemaNs.nspname = $1 AND tableClass.relname = $2 AND a.attnum > 0",
      [PLAYGROUND_SCHEMA_NAME, tableName]
    );
    const rowObjectList = queryResult.rows || [];
    // 同じ列が複数の索引に入っているときは、PRIMARY KEY と UNIQUE を優先して覚える
    rowObjectList.forEach((rowObject) => {
      const columnName = rowObject.column_name;
      // 初めて見る列なら、まず索引ありとして箱を作る
      if (!indexFlagMap[columnName]) {
        indexFlagMap[columnName] = { isPrimaryKey: false, isUnique: false, isIndexed: true };
      }
      // PRIMARY KEY の索引なら、その列を主キーとして覚える
      if (sqlCatalogFlagIsTrue(rowObject.indisprimary)) {
        indexFlagMap[columnName].isPrimaryKey = true;
      }
      // UNIQUE の索引なら、その列を一意として覚える
      if (sqlCatalogFlagIsTrue(rowObject.indisunique)) {
        indexFlagMap[columnName].isUnique = true;
      }
      indexFlagMap[columnName].isIndexed = true;
    });
  } catch (indexLookupError) {
    // 索引の照会に失敗したら、制約なしとして空の対応表を返す
    return {};
  }
  return indexFlagMap;
}

/**
 * 実験室の 1 表の行数を取る。
 *
 * 受け取る: tableName
 * 返す: 行数
 */
async function countPlaygroundTableRows(tableName) {
  const database = await ensurePlaygroundSchema();
  const quotedName = quoteSafeTableName(tableName);
  const queryResult = await database.query("SELECT COUNT(*) AS row_count FROM " + quotedName);
  const firstRow = (queryResult.rows || [])[0] || {};
  return Number(firstRow.row_count || 0);
}

/**
 * 実験室の 1 表から、先頭の数行を取る。
 *
 * 受け取る: tableName、sampleRowLimit
 * 返す: flatten した実行結果
 */
async function readPlaygroundTableSample(tableName, sampleRowLimit) {
  const database = await ensurePlaygroundSchema();
  const quotedName = quoteSafeTableName(tableName);
  const safeLimit = Number(sampleRowLimit) > 0 ? Number(sampleRowLimit) : PLAYGROUND_AI_SAMPLE_ROW_LIMIT;
  const queryResult = await database.query("SELECT * FROM " + quotedName + " LIMIT " + safeLimit);
  return flattenQueryResult(queryResult);
}

/**
 * 実験室にある表・VIEW の、AI 貼り付け用カタログを取る。
 *
 * 受け取る: なし
 * 返す: 表ごとの { objectName, objectKind, columnDetailList, columnNameList, sampleRowValueList, totalRowCount, lookupFailed }
 * 処理の流れ:
 * 1. 表・VIEW の一覧を取る
 * 2. 各対象について列・制約・先頭 3 行・全行数を読む
 * 3. 1 表が失敗しても、名前だけ残して次へ進む
 */
export async function readPlaygroundAiCatalog() {
  const objectList = await listPlaygroundObjectList();
  const catalogItemList = [];
  // 各表・VIEW について、コピー用の列とサンプル行を集める
  for (let objectIndex = 0; objectIndex < objectList.length; objectIndex += 1) {
    const objectItem = objectList[objectIndex];
    try {
      const columnDetailList = await readPlaygroundColumnDetailList(objectItem.objectName);
      const indexFlagMap = await readPlaygroundIndexFlagMap(objectItem.objectName);
      const samplePreview = await readPlaygroundTableSample(
        objectItem.objectName,
        PLAYGROUND_AI_SAMPLE_ROW_LIMIT
      );
      const totalRowCount = await countPlaygroundTableRows(objectItem.objectName);
      const mergedColumnList = columnDetailList.map((columnDetail) => {
        const indexFlag = indexFlagMap[columnDetail.columnName] ||
          indexFlagMap[String(columnDetail.columnName).toLowerCase()] ||
          {};
        return {
          columnName: columnDetail.columnName,
          typeName: columnDetail.typeName,
          isNullable: columnDetail.isNullable,
          isPrimaryKey: !!indexFlag.isPrimaryKey,
          isUnique: !!indexFlag.isUnique,
          isIndexed: !!indexFlag.isIndexed,
        };
      });
      catalogItemList.push({
        objectName: objectItem.objectName,
        objectKind: objectItem.objectKind,
        columnDetailList: mergedColumnList,
        columnNameList: samplePreview.columnNameList,
        sampleRowValueList: samplePreview.rowValueList,
        totalRowCount,
        lookupFailed: false,
      });
    } catch (tableCatalogError) {
      // この表だけ読めなくても、名前は残してコピーできるようにする
      catalogItemList.push({
        objectName: objectItem.objectName,
        objectKind: objectItem.objectKind,
        columnDetailList: [],
        columnNameList: [],
        sampleRowValueList: [],
        totalRowCount: 0,
        lookupFailed: true,
      });
    }
  }
  return catalogItemList;
}

/**
 * 問題の表定義を CREATE と INSERT で入れる。
 *
 * 受け取る: database（PGlite）、tableMap（問題 JSON の tables）
 * 返す: なし
 * 処理の流れ:
 * 1. 各表について CREATE TABLE を実行する
 * 2. 各行をプレースホルダ付き INSERT で入れる（値はパラメータ。SQL 文字列に埋め込まない）
 */
export async function applyTableDefinitions(database, tableMap) {
  const safeTableMap = tableMap || {};
  const tableNameList = Object.keys(safeTableMap);
  // 各表について CREATE してから行を入れる
  for (let tableIndex = 0; tableIndex < tableNameList.length; tableIndex += 1) {
    const tableName = tableNameList[tableIndex];
    const tableDef = safeTableMap[tableName];
    await database.exec(tableDef.create_sql);
    const columnNameList = tableDef.columns.map((column) => column.column_name);
    const rowList = tableDef.rows || [];
    // 各行を 1 件ずつ INSERT する
    for (let rowIndex = 0; rowIndex < rowList.length; rowIndex += 1) {
      const rowValues = rowList[rowIndex];
      const placeholderList = columnNameList.map((_, columnIndex) => `$${columnIndex + 1}`);
      const insertSql =
        `INSERT INTO ${tableName} (${columnNameList.join(", ")}) ` +
        `VALUES (${placeholderList.join(", ")})`;
      await database.query(insertSql, rowValues);
    }
  }
}

/**
 * セルの値を比較用にそろえる（bigint や数字の文字列を数値にする）。
 *
 * 受け取る: cellValue
 * 返す: 比較に使う値
 */
export function normalizeCellValue(cellValue) {
  if (cellValue === null || cellValue === undefined) {
    return null;
  }
  if (typeof cellValue === "bigint") {
    return Number(cellValue);
  }
  if (typeof cellValue === "string" && /^-?\d+$/.test(cellValue)) {
    // CHAR の 0001 など、先頭ゼロ付きは数値にしない
    if (/^-?0\d/.test(cellValue)) {
      return cellValue;
    }
    const asNumber = Number(cellValue);
    // 安全な整数の範囲なら数値として扱う（COUNT が文字列で返ることがある）
    if (Number.isSafeInteger(asNumber)) {
      return asNumber;
    }
  }
  return cellValue;
}

/**
 * PGlite の 1 結果を、列名配列と行の二次元配列に変換する。
 *
 * 受け取る: queryResult（PGlite の query / exec の 1 件）
 * 返す: { columnNameList, rowValueList, affectedRowCount }
 */
export function flattenQueryResult(queryResult) {
  const fieldList = queryResult.fields || [];
  const columnNameList = fieldList.map((field) => field.name);
  const objectRowList = queryResult.rows || [];
  const rowValueList = objectRowList.map((rowObject) =>
    columnNameList.map((columnName) => rowObject[columnName])
  );
  const affectedRowCount = queryResult.affectedRows ?? queryResult.rowCount ?? 0;
  return { columnNameList, rowValueList, affectedRowCount };
}

/**
 * SQL 文字列を実行し、最後の結果セットを返す。
 *
 * 受け取る: database、sqlText
 * 返す: { columnNameList, rowValueList, affectedRowCount, elapsedMs }
 * 処理の流れ:
 * 1. 開始時刻を取る
 * 2. exec で複数文もまとめて実行する
 * 3. 最後の結果を表の形に変換する
 */
export async function runSqlText(database, sqlText) {
  const startedAt = performance.now();
  const execReturn = await database.exec(sqlText);
  const elapsedMs = Math.round(performance.now() - startedAt);
  let resultList = execReturn;
  // exec が配列ではなく { results } の形で返る版に合わせる
  if (execReturn && !Array.isArray(execReturn) && Array.isArray(execReturn.results)) {
    resultList = execReturn.results;
  }
  if (!Array.isArray(resultList) || resultList.length === 0) {
    return { columnNameList: [], rowValueList: [], affectedRowCount: 0, elapsedMs };
  }
  const lastResult = resultList[resultList.length - 1];
  const flattened = flattenQueryResult(lastResult);
  return { ...flattened, elapsedMs };
}

/**
 * 問題の初期表を入れたうえで SQL を実行する。実行後は表を捨てない（呼び出し側が次で reset する）。
 *
 * 受け取る: tableMap、sqlText
 * 返す: runSqlText と同じ形
 */
export async function runSqlOnFreshTables(tableMap, sqlText) {
  const database = await resetDatabase();
  await applyTableDefinitions(database, tableMap || {});
  return runSqlText(database, sqlText);
}

/**
 * public スキーマにある実表の名前一覧を取る（VIEW は除く）。
 *
 * 受け取る: database
 * 返す: 表名の配列（小文字）
 */
async function listPublicBaseTableNameList(database) {
  const queryResult = await database.query(
    "SELECT table_name FROM information_schema.tables " +
      "WHERE table_schema = 'public' AND table_type = 'BASE TABLE' " +
      "ORDER BY table_name"
  );
  const tableNameList = [];
  const rowObjectList = queryResult.rows || [];
  // 各行の表名を小文字にして配列へ入れる
  rowObjectList.forEach((rowObject) => {
    tableNameList.push(String(rowObject.table_name).toLowerCase());
  });
  return tableNameList;
}

/**
 * 実行後の全表の中身を取る。INSERT / UPDATE / DELETE の判定用。
 *
 * 受け取る: database
 * 返す: { 表名: { columnNameList, rowValueList } }
 * 処理の流れ:
 * 1. public の実表名を取る
 * 2. 各表を SELECT * する
 * 3. 行は並べ替えてから返す（先頭列の順で揃え、判定で行順を問わない）
 */
export async function readPublicTableStateMap(database) {
  const tableNameList = await listPublicBaseTableNameList(database);
  const tableStateMap = {};
  // 各表について全行を読み、比較用に並べ替える
  for (let tableIndex = 0; tableIndex < tableNameList.length; tableIndex += 1) {
    const tableName = tableNameList[tableIndex];
    const quotedName = quoteSafeTableName(tableName);
    const queryResult = await database.query("SELECT * FROM " + quotedName);
    const flattened = flattenQueryResult(queryResult);
    const normalizedRowList = (flattened.rowValueList || []).map((rowValues) =>
      rowValues.map(normalizeCellValue)
    );
    tableStateMap[tableName] = {
      columnNameList: (flattened.columnNameList || []).map((columnName) =>
        String(columnName).toLowerCase()
      ),
      rowValueList: sortRowValueList(normalizedRowList),
    };
  }
  return tableStateMap;
}

/**
 * 行の配列を、セルの文字列化キーで並べ替える。
 *
 * 受け取る: rowValueList
 * 返す: 並べ替えた新しい配列
 */
function sortRowValueList(rowValueList) {
  return rowValueList.slice().sort((leftRow, rightRow) => {
    const leftKey = rowSortKey(leftRow);
    const rightKey = rowSortKey(rightRow);
    if (leftKey < rightKey) {
      return -1;
    }
    if (leftKey > rightKey) {
      return 1;
    }
    return 0;
  });
}

/**
 * public スキーマの表・VIEW・列・索引・外部キーを取る。CREATE / ALTER の判定用。
 *
 * 受け取る: database
 * 返す: { objectList, columnList, indexList, foreignKeyList, viewResultList }
 * 処理の流れ:
 * 1. information_schema から表と VIEW、列を読む
 * 2. pg_indexes から索引名を読む
 * 3. 外部キーは information_schema から読む（失敗したら空）
 * 4. 各 VIEW の SELECT * 結果も覚える
 */
export async function readPublicCatalogSnapshot(database) {
  const objectQuery = await database.query(
    "SELECT table_name, table_type FROM information_schema.tables " +
      "WHERE table_schema = 'public' AND table_type IN ('BASE TABLE', 'VIEW') " +
      "ORDER BY table_name"
  );
  const objectList = [];
  const objectRowList = objectQuery.rows || [];
  // 各オブジェクトを table / view に直して覚える
  objectRowList.forEach((rowObject) => {
    objectList.push({
      objectName: String(rowObject.table_name).toLowerCase(),
      objectKind: rowObject.table_type === "VIEW" ? "view" : "table",
    });
  });
  const columnQuery = await database.query(
    "SELECT table_name, column_name, data_type, character_maximum_length, numeric_precision, numeric_scale " +
      "FROM information_schema.columns WHERE table_schema = 'public' " +
      "ORDER BY table_name, ordinal_position"
  );
  const columnList = [];
  const columnRowList = columnQuery.rows || [];
  // 各列を、比較用の型名つきで覚える
  columnRowList.forEach((rowObject) => {
    columnList.push({
      objectName: String(rowObject.table_name).toLowerCase(),
      columnName: String(rowObject.column_name).toLowerCase(),
      typeName: formatSqlTypeNameForDisplay(
        rowObject.data_type,
        rowObject.character_maximum_length,
        rowObject.numeric_precision,
        rowObject.numeric_scale
      ),
    });
  });
  const indexQuery = await database.query(
    "SELECT indexname, tablename FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname"
  );
  const indexList = [];
  const indexRowList = indexQuery.rows || [];
  // 各索引の名前と対象表を覚える
  indexRowList.forEach((rowObject) => {
    indexList.push({
      indexName: String(rowObject.indexname).toLowerCase(),
      tableName: String(rowObject.tablename).toLowerCase(),
    });
  });
  let foreignKeyList = [];
  try {
    const foreignKeyQuery = await database.query(
      "SELECT kcu.table_name, kcu.column_name, ccu.table_name AS referenced_table_name " +
        "FROM information_schema.table_constraints AS tableConstraint " +
        "JOIN information_schema.key_column_usage AS kcu " +
        "ON tableConstraint.constraint_name = kcu.constraint_name " +
        "AND tableConstraint.table_schema = kcu.table_schema " +
        "JOIN information_schema.constraint_column_usage AS ccu " +
        "ON ccu.constraint_name = tableConstraint.constraint_name " +
        "AND ccu.table_schema = tableConstraint.table_schema " +
        "WHERE tableConstraint.constraint_type = 'FOREIGN KEY' " +
        "AND tableConstraint.table_schema = 'public' " +
        "ORDER BY kcu.table_name, kcu.column_name"
    );
    const foreignKeyRowList = foreignKeyQuery.rows || [];
    // 各外部キーを、制約名ではなく「どの列がどの表を指すか」で覚える
    foreignKeyRowList.forEach((rowObject) => {
      foreignKeyList.push({
        tableName: String(rowObject.table_name).toLowerCase(),
        columnName: String(rowObject.column_name).toLowerCase(),
        referencedTableName: String(rowObject.referenced_table_name).toLowerCase(),
      });
    });
  } catch (foreignKeyLookupError) {
    // 外部キーの照会に失敗したら、空の一覧のまま判定する
    foreignKeyList = [];
  }
  const viewResultList = [];
  // 各 VIEW の中身も読み、CREATE VIEW の SELECT が想定どおりかを見る
  for (let objectIndex = 0; objectIndex < objectList.length; objectIndex += 1) {
    const objectItem = objectList[objectIndex];
    if (objectItem.objectKind !== "view") {
      continue;
    }
    const quotedName = quoteSafeTableName(objectItem.objectName);
    const viewQuery = await database.query("SELECT * FROM " + quotedName);
    const flattened = flattenQueryResult(viewQuery);
    viewResultList.push({
      objectName: objectItem.objectName,
      columnNameList: (flattened.columnNameList || []).map((columnName) =>
        String(columnName).toLowerCase()
      ),
      rowValueList: sortRowValueList(
        (flattened.rowValueList || []).map((rowValues) => rowValues.map(normalizeCellValue))
      ),
    });
  }
  return { objectList, columnList, indexList, foreignKeyList, viewResultList };
}

/**
 * 問題の初期表を入れたうえで SQL を実行し、結果表・全表・定義をまとめて返す。
 *
 * 受け取る: tableMap、sqlText
 * 返す: { columnNameList, rowValueList, affectedRowCount, elapsedMs, tableStateMap, catalogSnapshot }
 * 処理の流れ:
 * 1. public を初期化し、問題の表を入れる
 * 2. SQL を実行する
 * 3. 実行後の全表と定義情報を読む
 */
export async function runProblemSqlWithSnapshots(tableMap, sqlText) {
  const database = await resetDatabase();
  await applyTableDefinitions(database, tableMap || {});
  const queryResult = await runSqlText(database, sqlText);
  const tableStateMap = await readPublicTableStateMap(database);
  const catalogSnapshot = await readPublicCatalogSnapshot(database);
  return {
    columnNameList: queryResult.columnNameList,
    rowValueList: queryResult.rowValueList,
    affectedRowCount: queryResult.affectedRowCount,
    elapsedMs: queryResult.elapsedMs,
    tableStateMap,
    catalogSnapshot,
  };
}

/**
 * 問題の判定方式を返す。書いていないときは結果表の比較にする。
 *
 * 受け取る: problemItem
 * 返す: result_set / table_state / catalog
 */
export function problemJudgeModeOf(problemItem) {
  const judgeMode = problemItem && problemItem.judge_mode;
  // 古い JSON で判定方式が無いときは、今までの結果表比較にする
  if (judgeMode === "table_state" || judgeMode === "catalog") {
    return judgeMode;
  }
  return "result_set";
}

/**
 * 2つの全表スナップショットが同じかを見る。
 *
 * 受け取る: userTableStateMap、modelTableStateMap
 * 返す: true / false
 * 処理の流れ:
 * 1. 表の名前集合を比べる
 * 2. 各表の列名と行のセルを比べる
 */
export function tableStateMapsMatch(userTableStateMap, modelTableStateMap) {
  const userTableNameList = Object.keys(userTableStateMap || {}).sort();
  const modelTableNameList = Object.keys(modelTableStateMap || {}).sort();
  if (userTableNameList.join("\0") !== modelTableNameList.join("\0")) {
    return false;
  }
  // 各表について列名と全行を比べる
  for (let tableIndex = 0; tableIndex < modelTableNameList.length; tableIndex += 1) {
    const tableName = modelTableNameList[tableIndex];
    const userTableState = userTableStateMap[tableName];
    const modelTableState = modelTableStateMap[tableName];
    const userColumnText = (userTableState.columnNameList || []).join("\0");
    const modelColumnText = (modelTableState.columnNameList || []).join("\0");
    // 列の並びが違うときは不一致にする
    if (userColumnText !== modelColumnText) {
      return false;
    }
    const rowMatch = resultsMatch(
      {
        columnNameList: userTableState.columnNameList,
        rowValueList: userTableState.rowValueList,
      },
      {
        columnNameList: modelTableState.columnNameList,
        rowValueList: modelTableState.rowValueList,
      },
      ""
    );
    // 1表でも中身が違うときは全体を不一致にする
    if (!rowMatch) {
      return false;
    }
  }
  return true;
}

/**
 * 一覧を、比較用の安定した文字列にする。
 *
 * 受け取る: objectList、keyNameList
 * 返す: 並べ替えてつないだ文字列
 */
function catalogListSortKey(objectList, keyNameList) {
  const lineList = (objectList || []).map((objectItem) =>
    keyNameList.map((keyName) => String(objectItem[keyName] || "")).join("\0")
  );
  lineList.sort();
  return lineList.join("\n");
}

/**
 * catalog_expect に書いた表・VIEW・索引が、スナップショットに含まれているかを見る。
 *
 * 受け取る: catalogSnapshot、catalogExpect
 * 返す: true / false
 */
function catalogExpectIsSatisfied(catalogSnapshot, catalogExpect) {
  // 期待定義が無いときは、スナップショット同士の比較だけにする
  if (!catalogExpect) {
    return true;
  }
  const objectNameSet = {};
  (catalogSnapshot.objectList || []).forEach((objectItem) => {
    objectNameSet[objectItem.objectName] = objectItem.objectKind;
  });
  const expectedTableList = catalogExpect.tables || [];
  // 各期待表について、名前と列が揃っているか見る
  for (let tableIndex = 0; tableIndex < expectedTableList.length; tableIndex += 1) {
    const expectedTable = expectedTableList[tableIndex];
    const tableName = String(expectedTable.table_name || "").toLowerCase();
    if (objectNameSet[tableName] !== "table") {
      return false;
    }
    const expectedColumnList = expectedTable.column_name_list || [];
    const actualColumnNameList = (catalogSnapshot.columnList || [])
      .filter((columnItem) => columnItem.objectName === tableName)
      .map((columnItem) => columnItem.columnName);
    // 期待した列が1つでも欠けていたら不一致
    for (let columnIndex = 0; columnIndex < expectedColumnList.length; columnIndex += 1) {
      const expectedColumnName = String(expectedColumnList[columnIndex]).toLowerCase();
      if (actualColumnNameList.indexOf(expectedColumnName) < 0) {
        return false;
      }
    }
  }
  const expectedViewList = catalogExpect.views || [];
  // 各期待 VIEW が存在するかを見る
  for (let viewIndex = 0; viewIndex < expectedViewList.length; viewIndex += 1) {
    const expectedView = expectedViewList[viewIndex];
    const viewName = String(expectedView.view_name || "").toLowerCase();
    if (objectNameSet[viewName] !== "view") {
      return false;
    }
  }
  const expectedIndexList = catalogExpect.indexes || [];
  const actualIndexKeyList = (catalogSnapshot.indexList || []).map(
    (indexItem) => indexItem.indexName + "\0" + indexItem.tableName
  );
  // 各期待索引が存在するかを見る
  for (let indexIndex = 0; indexIndex < expectedIndexList.length; indexIndex += 1) {
    const expectedIndex = expectedIndexList[indexIndex];
    const indexKey =
      String(expectedIndex.index_name || "").toLowerCase() +
      "\0" +
      String(expectedIndex.table_name || "").toLowerCase();
    if (actualIndexKeyList.indexOf(indexKey) < 0) {
      return false;
    }
  }
  const missingColumnList = catalogExpect.missing_columns || [];
  // DROP COLUMN 用: 消えてほしい列が残っていたら不一致
  for (let missingIndex = 0; missingIndex < missingColumnList.length; missingIndex += 1) {
    const missingColumn = missingColumnList[missingIndex];
    const tableName = String(missingColumn.table_name || "").toLowerCase();
    const columnName = String(missingColumn.column_name || "").toLowerCase();
    const stillExists = (catalogSnapshot.columnList || []).some(
      (columnItem) => columnItem.objectName === tableName && columnItem.columnName === columnName
    );
    if (stillExists) {
      return false;
    }
  }
  const expectedForeignKeyList = catalogExpect.foreign_keys || [];
  const actualForeignKeyList = (catalogSnapshot.foreignKeyList || []).map(
    (foreignKeyItem) =>
      foreignKeyItem.tableName + "\0" + foreignKeyItem.columnName + "\0" + foreignKeyItem.referencedTableName
  );
  // 各期待外部キーが存在するかを見る
  for (let foreignKeyIndex = 0; foreignKeyIndex < expectedForeignKeyList.length; foreignKeyIndex += 1) {
    const expectedForeignKey = expectedForeignKeyList[foreignKeyIndex];
    const foreignKeyText =
      String(expectedForeignKey.table_name || "").toLowerCase() +
      "\0" +
      String(expectedForeignKey.column_name || "").toLowerCase() +
      "\0" +
      String(expectedForeignKey.referenced_table_name || "").toLowerCase();
    if (actualForeignKeyList.indexOf(foreignKeyText) < 0) {
      return false;
    }
  }
  return true;
}

/**
 * 2つの定義スナップショットが同じかを見る。
 *
 * 受け取る: userCatalogSnapshot、modelCatalogSnapshot、catalogExpect（任意）
 * 返す: true / false
 * 処理の流れ:
 * 1. 表・VIEW・列・索引・外部キーを並べて比べる
 * 2. catalog_expect があれば、その要件も満たすかを見る
 */
export function catalogSnapshotsMatch(userCatalogSnapshot, modelCatalogSnapshot, catalogExpect) {
  const userObjectKey = catalogListSortKey(userCatalogSnapshot.objectList, ["objectName", "objectKind"]);
  const modelObjectKey = catalogListSortKey(modelCatalogSnapshot.objectList, ["objectName", "objectKind"]);
  if (userObjectKey !== modelObjectKey) {
    return false;
  }
  const userColumnKey = catalogListSortKey(userCatalogSnapshot.columnList, [
    "objectName",
    "columnName",
    "typeName",
  ]);
  const modelColumnKey = catalogListSortKey(modelCatalogSnapshot.columnList, [
    "objectName",
    "columnName",
    "typeName",
  ]);
  if (userColumnKey !== modelColumnKey) {
    return false;
  }
  const userIndexKey = catalogListSortKey(userCatalogSnapshot.indexList, ["indexName", "tableName"]);
  const modelIndexKey = catalogListSortKey(modelCatalogSnapshot.indexList, ["indexName", "tableName"]);
  if (userIndexKey !== modelIndexKey) {
    return false;
  }
  const userForeignKey = catalogListSortKey(userCatalogSnapshot.foreignKeyList, [
    "tableName",
    "columnName",
    "referencedTableName",
  ]);
  const modelForeignKey = catalogListSortKey(modelCatalogSnapshot.foreignKeyList, [
    "tableName",
    "columnName",
    "referencedTableName",
  ]);
  if (userForeignKey !== modelForeignKey) {
    return false;
  }
  const userViewResultList = userCatalogSnapshot.viewResultList || [];
  const modelViewResultList = modelCatalogSnapshot.viewResultList || [];
  if (userViewResultList.length !== modelViewResultList.length) {
    return false;
  }
  const userViewByName = {};
  userViewResultList.forEach((viewResult) => {
    userViewByName[viewResult.objectName] = viewResult;
  });
  // 各 VIEW の結果表を、模範と同じかを見る
  for (let viewIndex = 0; viewIndex < modelViewResultList.length; viewIndex += 1) {
    const modelViewResult = modelViewResultList[viewIndex];
    const userViewResult = userViewByName[modelViewResult.objectName];
    if (!userViewResult) {
      return false;
    }
    const viewMatch = resultsMatch(
      {
        columnNameList: userViewResult.columnNameList,
        rowValueList: userViewResult.rowValueList,
      },
      {
        columnNameList: modelViewResult.columnNameList,
        rowValueList: modelViewResult.rowValueList,
      },
      ""
    );
    if (!viewMatch) {
      return false;
    }
  }
  return catalogExpectIsSatisfied(userCatalogSnapshot, catalogExpect);
}

/**
 * 問題の判定方式に合わせて、利用者実行と模範実行を比べる。
 *
 * 受け取る: problemItem、userRunSnapshot、modelRunSnapshot
 * 返す: true / false
 * 処理の流れ:
 * 1. judge_mode を読む
 * 2. table_state なら全表、catalog なら定義、それ以外は結果表を比べる
 * 3. CREATE VIEW のように結果表もある catalog 問は、定義と結果表の両方を見る
 */
export function judgeProblemRun(problemItem, userRunSnapshot, modelRunSnapshot) {
  const judgeMode = problemJudgeModeOf(problemItem);
  // 実行後の全表を比べる（INSERT / UPDATE / DELETE / トランザクション）
  if (judgeMode === "table_state") {
    return tableStateMapsMatch(userRunSnapshot.tableStateMap, modelRunSnapshot.tableStateMap);
  }
  // 表・VIEW・索引の定義を比べる（CREATE / ALTER）
  if (judgeMode === "catalog") {
    const catalogOk = catalogSnapshotsMatch(
      userRunSnapshot.catalogSnapshot,
      modelRunSnapshot.catalogSnapshot,
      problemItem.catalog_expect
    );
    const modelHasResultSet = (modelRunSnapshot.columnNameList || []).length > 0;
    // VIEW 作成のあと SELECT しているときは、結果表も一致させる
    if (modelHasResultSet) {
      return catalogOk && resultsMatch(userRunSnapshot, modelRunSnapshot, problemItem.model_sql);
    }
    return catalogOk;
  }
  return resultsMatch(userRunSnapshot, modelRunSnapshot, problemItem.model_sql);
}

/**
 * 行を文字列化して並べ替え用のキーにする。
 *
 * 受け取る: rowValues（1行の配列）
 * 返す: 比較用文字列
 */
function rowSortKey(rowValues) {
  return JSON.stringify(rowValues);
}

/**
 * 利用者の結果と模範解答の結果が同じかを見る。
 *
 * 受け取る: userResult、modelResult、modelSql（ORDER BY が無ければ行順を無視する）
 * 返す: true / false
 * 処理の流れ:
 * 1. 列数が違うなら不一致
 * 2. 列名を小文字で比べる
 * 3. 行数を比べる
 * 4. 模範に ORDER BY が無ければ両方を並べ替えてからセルを比べる
 */
export function resultsMatch(userResult, modelResult, modelSql) {
  const userColumns = userResult.columnNameList || [];
  const modelColumns = modelResult.columnNameList || [];
  if (userColumns.length !== modelColumns.length) {
    return false;
  }
  // 各列名を小文字にして順番どおり一致するか見る
  for (let columnIndex = 0; columnIndex < modelColumns.length; columnIndex += 1) {
    if (String(userColumns[columnIndex]).toLowerCase() !== String(modelColumns[columnIndex]).toLowerCase()) {
      return false;
    }
  }
  let userRows = (userResult.rowValueList || []).map((row) => row.map(normalizeCellValue));
  let modelRows = (modelResult.rowValueList || []).map((row) => row.map(normalizeCellValue));
  if (userRows.length !== modelRows.length) {
    return false;
  }
  const modelSqlUpper = String(modelSql || "").toUpperCase();
  const hasOrderBy = modelSqlUpper.indexOf("ORDER BY") >= 0;
  // 模範に並べ替え指定が無いときは、行の順は問わない
  if (!hasOrderBy) {
    userRows = userRows.slice().sort((leftRow, rightRow) => {
      const leftKey = rowSortKey(leftRow);
      const rightKey = rowSortKey(rightRow);
      if (leftKey < rightKey) {
        return -1;
      }
      if (leftKey > rightKey) {
        return 1;
      }
      return 0;
    });
    modelRows = modelRows.slice().sort((leftRow, rightRow) => {
      const leftKey = rowSortKey(leftRow);
      const rightKey = rowSortKey(rightRow);
      if (leftKey < rightKey) {
        return -1;
      }
      if (leftKey > rightKey) {
        return 1;
      }
      return 0;
    });
  }
  // 各行・各セルを同じ順で比べる
  for (let rowIndex = 0; rowIndex < modelRows.length; rowIndex += 1) {
    const userRow = userRows[rowIndex];
    const modelRow = modelRows[rowIndex];
    if (userRow.length !== modelRow.length) {
      return false;
    }
    for (let cellIndex = 0; cellIndex < modelRow.length; cellIndex += 1) {
      if (userRow[cellIndex] !== modelRow[cellIndex]) {
        return false;
      }
    }
  }
  return true;
}
