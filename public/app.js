/**
 * 試して覚えるSQL の画面操作。
 *
 * 含まれるもの:
 * - トップ画面（ランク・問題一覧）と演習画面（表・エディタ・実行）
 * - SQL実験室（CREATE TABLE した表は次の実行でも残る。練習用の世界の表を入れられる。BEGIN 失敗は自動 ROLLBACK。直前の表に戻せる）
 * - problems.json と playground-worlds.json の読み込みと進捗（localStorage）
 * - PGlite エンジンへの実行依頼と正解判定の表示
 * - エディタの色分け・括弧の自動閉じ・sql-formatter による整形・入力履歴・下書き保存・行頭空白の中点と深さ色・引用符囲みの付け外し・元に戻す
 * - 実験室の AI 用出力（表の列・型・制約・先頭行）
 *
 * 処理の流れ:
 * 1. 問題 JSON を読み、エンジンを起動する
 * 2. トップでランクと問題を選ぶか、実験室を開く
 * 3. 演習は実行のたび表を初期化する。実験室は表を残す
 */

import {
  startSqlEngine,
  getEngineStatus,
  runProblemSqlWithSnapshots,
  problemJudgeModeOf,
  judgeProblemRun,
  runPlaygroundSqlText,
  hasPlaygroundSafetySnapshot,
  restorePlaygroundLastRun,
  listPlaygroundObjectList,
  listPlaygroundTableColumnList,
  readPlaygroundTablePreview,
  readPlaygroundColumnTypeMap,
  readPlaygroundIndexColumnMap,
  readPlaygroundAiCatalog,
  formatWrittenSqlTypeForDisplay,
  resetPlaygroundSchema,
  loadPlaygroundWorldTables,
} from "./sql-engine.js?v=20261212-indent";

// 実験室の予約語。グループのスイッチで隠せる。予測変換は全グループを結合した順。
const PLAYGROUND_KEYWORD_GROUP_LIST = [
  {
    groupId: "queryGroup",
    groupLabel: "操作・条件",
    wordList: [
      "SELECT",
      "FROM",
      "WHERE",
      "HAVING",
      "JOIN",
      "ON",
      "GROUP BY",
      "ORDER BY",
      "INSERT",
      "INTO",
      "VALUES",
      "UPDATE",
      "SET",
      "DELETE",
      "OFFSET",
      "FETCH",
      "NEXT",
      "ROWS",
      "ONLY",
      "LIMIT",
      "ASC",
      "DESC",
      "UNION",
      "LEFT JOIN",
      "INNER JOIN",
    ],
  },
  {
    groupId: "logicGroup",
    groupLabel: "論理・比較",
    wordList: [
      "AND",
      "OR",
      "NOT",
      "IN",
      "BETWEEN",
      "LIKE",
      "IS",
      "NULL",
      "IS NULL",
      "NOT NULL",
    ],
  },
  {
    groupId: "defineGroup",
    groupLabel: "定義・制御",
    wordList: [
      "CREATE TABLE",
      "CREATE VIEW",
      "CREATE INDEX",
      "ALTER TABLE",
      "DROP TABLE",
      "CREATE",
      "ALTER",
      "DROP",
      "TABLE",
      "VIEW",
      "INDEX",
      "AS",
      "DISTINCT",
      "CASE",
      "WHEN",
      "THEN",
      "ELSE",
      "END",
      "REFERENCES",
      "CHECK",
      "BEGIN",
      "COMMIT",
      "ROLLBACK",
      "SAVEPOINT",
      "START TRANSACTION",
      "ISOLATION LEVEL",
      "READ COMMITTED",
      "REPEATABLE READ",
      "SERIALIZABLE",
      "READ UNCOMMITTED",
      "ADD",
      "COLUMN",
      "ADD COLUMN",
      "DROP COLUMN",
      "ALTER COLUMN",
      "RENAME",
      "CONSTRAINT",
      "FOREIGN KEY",
      "UNIQUE",
      "CASCADE",
      "RESTRICT",
      "DEFAULT",
    ],
  },
  {
    groupId: "typeGroup",
    groupLabel: "型",
    wordList: [
      "INTEGER",
      "TEXT",
      "VARCHAR",
      "CHAR",
      "DATE",
      "TIMESTAMP",
      "BOOLEAN",
      "PRIMARY KEY",
    ],
  },
  {
    groupId: "functionGroup",
    groupLabel: "関数",
    wordList: [
      "COUNT",
      "SUM",
      "AVG",
      "MIN",
      "MAX",
      "ROUND",
      "CAST",
      "COALESCE",
    ],
  },
];
const PLAYGROUND_KEYWORD_ON = [];
// 各グループの語を、重複なく 1 本の配列へつなぐ（チップ非表示でも予測変換は全部使う）
PLAYGROUND_KEYWORD_GROUP_LIST.forEach((keywordGroup) => {
  // グループ内の各語について、まだ無いときだけ足す
  keywordGroup.wordList.forEach((word) => {
    // 先に出た語を残す（CREATE TABLE を CREATE より先に保つ）
    if (PLAYGROUND_KEYWORD_ON.indexOf(word) < 0) {
      PLAYGROUND_KEYWORD_ON.push(word);
    }
  });
});
const PLAYGROUND_OPERATOR_ON = ["=", "<>", ">=", "<=", ">", "<", "+", "-"];

const PROGRESS_STORAGE_KEY = "sql-learning-progress-v1";
const KEYWORD_VISIBLE_KEY = "sql-learning-kw-visible-v1";
const KEYWORD_GROUP_VISIBLE_KEY = "sql-learning-kw-group-v1";
const SUGGEST_DEFAULT_KEY = "sql-learning-suggest-default-v1";
const HIDE_DONE_KEY = "sql-learning-hide-done-v1";
const DRAFT_STORAGE_KEY = "sql-learning-draft-v1";
const SQL_HISTORY_MAX = 20;
const SQL_UNDO_MAX = 80;
const SQL_UNDO_COALESCE_MS = 400;
const INDENT_SPACE_TEXT = "    ";
const HIGHLIGHT_KEYWORD_SET = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "LIKE",
  "BETWEEN",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "ON",
  "GROUP",
  "BY",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "NEXT",
  "ROWS",
  "ONLY",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "TABLE",
  "DROP",
  "ALTER",
  "PRIMARY",
  "KEY",
  "AS",
  "DISTINCT",
  "ASC",
  "DESC",
  "UNION",
  "ALL",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "CHECK",
  "EXISTS",
  "WITH",
  "RETURNING",
  "REFERENCES",
  "VIEW",
  "INDEX",
  "CROSS",
  "NATURAL",
  "USING",
  "EXCEPT",
  "INTERSECT",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "START",
  "TRANSACTION",
  "ISOLATION",
  "LEVEL",
  "READ",
  "COMMITTED",
  "REPEATABLE",
  "SERIALIZABLE",
  "UNCOMMITTED",
  "ADD",
  "COLUMN",
  "RENAME",
  "CONSTRAINT",
  "FOREIGN",
  "UNIQUE",
  "CASCADE",
  "RESTRICT",
  "DEFAULT",
]);
const HIGHLIGHT_TYPE_SET = new Set([
  "INTEGER",
  "INT",
  "BIGINT",
  "SMALLINT",
  "TEXT",
  "VARCHAR",
  "CHAR",
  "DATE",
  "TIMESTAMP",
  "TIME",
  "BOOLEAN",
  "BOOL",
  "NUMERIC",
  "DECIMAL",
  "REAL",
  "FLOAT",
  "DOUBLE",
  "SERIAL",
]);
const HIGHLIGHT_FUNCTION_SET = new Set([
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "ROUND",
  "CAST",
  "COALESCE",
]);
/**
 * 色分けで特別扱いする語か（予約語・型・関数）。
 *
 * 受け取る: wordUpper
 * 返す: true / false
 */
function isSqlHighlightSpecialWord(wordUpper) {
  return (
    HIGHLIGHT_KEYWORD_SET.has(wordUpper) ||
    HIGHLIGHT_TYPE_SET.has(wordUpper) ||
    HIGHLIGHT_FUNCTION_SET.has(wordUpper)
  );
}
const TYPE_WITH_LENGTH_SET = new Set(["CHAR", "VARCHAR", "NUMERIC", "DECIMAL"]);
const BRACKET_DEPTH_CYCLE = 4;
const SQL_FORMATTER_OPTION_MAP = {
  language: "postgresql",
  tabWidth: 4,
  keywordCase: "upper",
  dataTypeCase: "upper",
  functionCase: "upper",
  logicalOperatorNewline: "before",
};

let problemList = [];
let rankNameList = ["初級", "中級", "上級", "超級"];
let currentProblemIndex = 0;
let activeTableName = null;
let isPlaygroundMode = false;
let playgroundTableNameList = [];
let playgroundTableColumnList = [];
let playgroundObjectList = [];
let activePlaygroundTableName = null;
let engineIsReady = false;
let lastRunSnapshot = null;
let outerTabName = "table";
const expectedHtmlCache = {};
let selectedRankName = "初級";
let doneProblemIdList = loadDoneProblemIdList();
let hideDoneProblems = false;
try {
  hideDoneProblems = localStorage.getItem(HIDE_DONE_KEY) === "1";
} catch (storageError) {
  hideDoneProblems = false;
}
let drawerOpenRankMap = null;
let suggestCandidateList = [];
let suggestActiveIndex = 0;
let lastFocusedElement = null;
let sqlHistoryTextList = [];
let draftSaveTimer = null;
let playgroundWrittenNameMap = {};
let playgroundWorldList = [];
let sqlUndoSnapshotList = [];
let sqlRedoSnapshotList = [];
let lastSqlUndoRecordAt = 0;
let isApplyingSqlUndo = false;

const sqlInputElement = () => document.getElementById("sqlInput");
const lineNumsElement = () => document.getElementById("lineNums");
const sqlHighlightElement = () => document.getElementById("sqlHighlight");

/**
 * id から要素を取る。
 *
 * 受け取る: elementId
 * 返す: 要素（無ければ null）
 */
function getElement(elementId) {
  return document.getElementById(elementId);
}

/**
 * HTML に出してよい文字列にする。
 *
 * 受け取る: rawText
 * 返す: エスケープ済み文字列
 */
function escapeHtml(rawText) {
  return String(rawText)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 解けた問題 id の配列を localStorage から読む。
 *
 * 受け取る: なし
 * 返す: 文字列の配列
 */
function loadDoneProblemIdList() {
  try {
    const rawJson = localStorage.getItem(PROGRESS_STORAGE_KEY) || "[]";
    const parsedList = JSON.parse(rawJson);
    if (Array.isArray(parsedList)) {
      return parsedList;
    }
    return [];
  } catch (parseError) {
    return [];
  }
}

/**
 * 解けた問題 id を保存する。
 *
 * 受け取る: problemIdList
 * 返す: なし
 */
function saveDoneProblemIdList(problemIdList) {
  try {
    localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(problemIdList));
  } catch (saveError) {
    // 保存できなくても演習は続ける（プライベートモード等）
  }
}

/**
 * その問題を解済みか。
 *
 * 受け取る: problemId
 * 返す: true / false
 */
function isProblemDone(problemId) {
  return doneProblemIdList.indexOf(problemId) >= 0;
}

/**
 * 解済みに足す。
 *
 * 受け取る: problemId
 * 返す: なし
 */
function markProblemDone(problemId) {
  if (!isProblemDone(problemId)) {
    doneProblemIdList.push(problemId);
    saveDoneProblemIdList(doneProblemIdList);
  }
}

/**
 * 今選んでいる問題オブジェクト。
 *
 * 受け取る: なし
 * 返す: 問題 1 件
 */
function currentProblem() {
  return problemList[currentProblemIndex];
}

/**
 * 今の画面で使うキーワードと列名・表名の候補を返す。
 *
 * 受け取る: なし
 * 返す: { keyword_on, keyword_off, operator_on, operator_off, columnWordList }
 */
function getKeywordBundle() {
  // 実験室は固定の予約語と、作った表名・列名を候補にする
  if (isPlaygroundMode) {
    return {
      keyword_on: PLAYGROUND_KEYWORD_ON,
      keyword_off: [],
      operator_on: PLAYGROUND_OPERATOR_ON,
      operator_off: [],
      columnWordList: collectPlaygroundColumnWords(),
    };
  }
  const problemItem = currentProblem();
  return {
    keyword_on: problemItem.keyword_on,
    keyword_off: problemItem.keyword_off,
    operator_on: problemItem.operator_on || [],
    operator_off: problemItem.operator_off || [],
    columnWordList: collectColumnWords(problemItem),
  };
}

/**
 * 実験室の表名と列名を、チップと予測変換用の配列にする。
 *
 * 受け取る: なし
 * 返す: 表名、列名、（表が複数なら）表名.列名 の配列
 *
 * 処理の流れ:
 * 1. 表名を先に入れる
 * 2. 列名を重複なく足す
 * 3. 表が 2 つ以上あるときは 表名.列名 も足す
 */
function collectPlaygroundColumnWords() {
  const wordList = playgroundTableNameList.map((tableName) => displayPlaygroundObjectName(tableName));
  // 各列について、列名と（必要なとき）表名付きの名前を足す
  playgroundTableColumnList.forEach((tableColumn) => {
    // 同じ列名が別の表にあっても、候補は 1 回だけ出す
    if (wordList.indexOf(tableColumn.columnName) < 0) {
      wordList.push(tableColumn.columnName);
    }
    const dottedName =
      displayPlaygroundObjectName(tableColumn.tableName) + "." + tableColumn.columnName;
    // 表が複数あるときだけ 表.列 を足す（1 表なら列名だけで足りる）
    if (playgroundTableNameList.length > 1 && wordList.indexOf(dottedName) < 0) {
      wordList.push(dottedName);
    }
  });
  return wordList;
}

/**
 * 問題 JSON の tables を返す。CREATE TABLE 問など空のときは空オブジェクト。
 *
 * 受け取る: problemItem
 * 返す: 表名をキーにした定義オブジェクト
 */
function problemTableMap(problemItem) {
  if (!problemItem || !problemItem.tables) {
    return {};
  }
  return problemItem.tables;
}

/**
 * 問題の表名と列名を、チップと予測変換用の配列にする。
 *
 * 受け取る: problemItem
 * 返す: 表名、列名、（表が複数なら）表名.列名 の配列
 */
function collectColumnWords(problemItem) {
  const wordList = [];
  const tableNameList = Object.keys(problemTableMap(problemItem));
  // 各表について、表名と列名を候補へ足す
  tableNameList.forEach((tableName) => {
    wordList.push(tableName);
    problemTableMap(problemItem)[tableName].columns.forEach((column) => {
      if (wordList.indexOf(column.column_name) < 0) {
        wordList.push(column.column_name);
      }
      const dottedName = tableName + "." + column.column_name;
      if (tableNameList.length > 1 && wordList.indexOf(dottedName) < 0) {
        wordList.push(dottedName);
      }
    });
  });
  return wordList;
}

/**
 * カタログ上の表名を、利用者が CREATE で書いた表記に直す。
 *
 * 受け取る: catalogName
 * 返す: 表示用の表名
 */
function displayPlaygroundObjectName(catalogName) {
  const lowerName = String(catalogName || "").toLowerCase();
  if (playgroundWrittenNameMap[lowerName]) {
    return playgroundWrittenNameMap[lowerName];
  }
  return catalogName;
}

/**
 * 二重引用符で囲んだ識別子から中の名前を取る。
 *
 * 受け取る: quotedText
 * 返す: 中の文字列。囲みでなければそのまま
 */
function unwrapQuotedIdentText(quotedText) {
  const rawText = String(quotedText || "");
  // 二重引用符で囲まれていれば、中身だけ残す
  if (rawText.length >= 2 && rawText.charAt(0) === '"' && rawText.charAt(rawText.length - 1) === '"') {
    return rawText.slice(1, -1).replace(/""/g, '"');
  }
  return rawText;
}

/**
 * CREATE TABLE / VIEW で書いた表名の表記を覚える。
 *
 * 受け取る: sqlText
 * 返す: なし
 *
 * 処理の流れ:
 * 1. SQL を語句に分ける
 * 2. CREATE TABLE / CREATE VIEW の直後の名前を取る
 * 3. 小文字キーで、書いたときの表記を残す
 */
function rememberWrittenPlaygroundNames(sqlText) {
  const tokenList = tokenizeSqlForFormat(sqlText);
  const significantList = [];
  tokenList.forEach((tokenItem) => {
    // 空白とコメントは名前探しの邪魔なので外す
    if (tokenItem.kind !== "space" && tokenItem.kind !== "comment") {
      significantList.push(tokenItem);
    }
  });
  let tokenIndex = 0;
  while (tokenIndex < significantList.length) {
    const currentToken = significantList[tokenIndex];
    // CREATE で始まらない語句は飛ばす
    if (currentToken.kind !== "word" || currentToken.text.toUpperCase() !== "CREATE") {
      tokenIndex += 1;
      continue;
    }
    let lookIndex = tokenIndex + 1;
    while (lookIndex < significantList.length && significantList[lookIndex].kind === "word") {
      const skipWord = significantList[lookIndex].text.toUpperCase();
      // OR REPLACE / TEMP などは表名ではないので飛ばす
      if (
        skipWord === "OR" ||
        skipWord === "REPLACE" ||
        skipWord === "TEMP" ||
        skipWord === "TEMPORARY" ||
        skipWord === "UNLOGGED"
      ) {
        lookIndex += 1;
        continue;
      }
      break;
    }
    if (lookIndex >= significantList.length || significantList[lookIndex].kind !== "word") {
      tokenIndex += 1;
      continue;
    }
    const kindWord = significantList[lookIndex].text.toUpperCase();
    // TABLE と VIEW 以外の CREATE は対象外
    if (kindWord !== "TABLE" && kindWord !== "VIEW") {
      tokenIndex += 1;
      continue;
    }
    lookIndex += 1;
    if (
      lookIndex + 2 < significantList.length &&
      significantList[lookIndex].kind === "word" &&
      significantList[lookIndex].text.toUpperCase() === "IF" &&
      significantList[lookIndex + 1].kind === "word" &&
      significantList[lookIndex + 1].text.toUpperCase() === "NOT" &&
      significantList[lookIndex + 2].kind === "word" &&
      significantList[lookIndex + 2].text.toUpperCase() === "EXISTS"
    ) {
      lookIndex += 3;
    }
    if (lookIndex >= significantList.length) {
      tokenIndex += 1;
      continue;
    }
    let nameToken = significantList[lookIndex];
    // schema.table ならドットの後ろを表名にする
    if (
      lookIndex + 2 < significantList.length &&
      significantList[lookIndex + 1].kind === "punct" &&
      significantList[lookIndex + 1].text === "."
    ) {
      nameToken = significantList[lookIndex + 2];
    }
    let writtenName = "";
    if (nameToken.kind === "word") {
      writtenName = nameToken.text;
    } else if (nameToken.kind === "string") {
      writtenName = unwrapQuotedIdentText(nameToken.text);
    }
    // 名前が取れたときだけ、書いた表記を残す
    if (writtenName) {
      playgroundWrittenNameMap[writtenName.toLowerCase()] = writtenName;
    }
    tokenIndex = lookIndex + 1;
  }
}

/**
 * FROM / JOIN の後ろにある表名と別名の組を集める。
 *
 * 受け取る: sqlText
 * 返す: { aliasText, tableName } の配列
 *
 * 処理の流れ:
 * 1. SQL を語句に分ける
 * 2. FROM または JOIN の次の語を表名にする
 * 3. AS の次、または予約語でない次の語を別名にする
 */
function collectTableAliasList(sqlText) {
  const tokenList = tokenizeSqlForFormat(sqlText);
  const significantList = [];
  tokenList.forEach((tokenItem) => {
    // 空白とコメントは読み飛ばす
    if (tokenItem.kind !== "space" && tokenItem.kind !== "comment") {
      significantList.push(tokenItem);
    }
  });
  const aliasList = [];
  let tokenIndex = 0;
  while (tokenIndex < significantList.length) {
    const currentToken = significantList[tokenIndex];
    const currentUpper =
      currentToken.kind === "word" ? currentToken.text.toUpperCase() : "";
    // FROM か JOIN の次だけを、表の置き場として見る
    if (currentToken.kind !== "word" || (currentUpper !== "FROM" && currentUpper !== "JOIN")) {
      tokenIndex += 1;
      continue;
    }
    let lookIndex = tokenIndex + 1;
    while (lookIndex < significantList.length) {
      const tableToken = significantList[lookIndex];
      let tableName = "";
      if (tableToken.kind === "word") {
        tableName = tableToken.text;
      } else if (tableToken.kind === "string") {
        tableName = unwrapQuotedIdentText(tableToken.text);
      } else {
        break;
      }
      lookIndex += 1;
      // schema.table ならドットの後ろを表名にする
      if (
        lookIndex + 1 < significantList.length &&
        significantList[lookIndex].kind === "punct" &&
        significantList[lookIndex].text === "."
      ) {
        const afterDotToken = significantList[lookIndex + 1];
        if (afterDotToken.kind === "word") {
          tableName = afterDotToken.text;
        } else if (afterDotToken.kind === "string") {
          tableName = unwrapQuotedIdentText(afterDotToken.text);
        }
        lookIndex += 2;
      }
      let aliasText = "";
      if (lookIndex < significantList.length) {
        const nextToken = significantList[lookIndex];
        // AS の次の語は別名
        if (nextToken.kind === "word" && nextToken.text.toUpperCase() === "AS") {
          const aliasToken = significantList[lookIndex + 1];
          if (aliasToken && aliasToken.kind === "word") {
            aliasText = aliasToken.text;
          } else if (aliasToken && aliasToken.kind === "string") {
            aliasText = unwrapQuotedIdentText(aliasToken.text);
          }
          lookIndex += aliasText ? 2 : 1;
        } else if (
          nextToken.kind === "word" &&
          !isSqlHighlightSpecialWord(nextToken.text.toUpperCase())
        ) {
          // AS を省略した別名（employees E の E）
          aliasText = nextToken.text;
          lookIndex += 1;
        }
      }
      // 別名があるときだけ候補用の組を足す
      if (aliasText) {
        aliasList.push({ aliasText, tableName });
      }
      // カンマのあとに別の表が続く
      if (
        lookIndex < significantList.length &&
        significantList[lookIndex].kind === "punct" &&
        significantList[lookIndex].text === ","
      ) {
        lookIndex += 1;
        continue;
      }
      break;
    }
    tokenIndex += 1;
  }
  return aliasList;
}

/**
 * 別名.列名 の予測変換候補を作る。
 *
 * 受け取る: sqlText
 * 返す: E.emp_name のような文字列の配列
 */
function collectAliasDottedColumnWords(sqlText) {
  const aliasList = collectTableAliasList(sqlText);
  const wordList = [];
  const columnPairList = [];
  // 実験室は作った表の列、問題は JSON の列を使う
  if (isPlaygroundMode) {
    playgroundTableColumnList.forEach((tableColumn) => {
      columnPairList.push({
        tableName: tableColumn.tableName,
        columnName: tableColumn.columnName,
      });
    });
  } else if (problemList.length) {
    const problemItem = currentProblem();
    if (problemItem && problemItem.tables) {
      Object.keys(problemTableMap(problemItem)).forEach((tableName) => {
        problemTableMap(problemItem)[tableName].columns.forEach((columnItem) => {
          columnPairList.push({
            tableName,
            columnName: columnItem.column_name,
          });
        });
      });
    }
  }
  aliasList.forEach((aliasItem) => {
    const aliasLower = aliasItem.tableName.toLowerCase();
    columnPairList.forEach((columnPair) => {
      // 別名が指す表と列の表名が同じときだけ、別名.列名 を足す
      if (String(columnPair.tableName).toLowerCase() === aliasLower) {
        const dottedName = aliasItem.aliasText + "." + columnPair.columnName;
        if (wordList.indexOf(dottedName) < 0) {
          wordList.push(dottedName);
        }
      }
    });
  });
  return wordList;
}

/**
 * エディタのいまの文字と選択範囲を取る。
 *
 * 受け取る: inputElement
 * 返す: { text, selectionStart, selectionEnd }
 */
function captureSqlEditorSnapshot(inputElement) {
  return {
    text: inputElement.value,
    selectionStart: inputElement.selectionStart || 0,
    selectionEnd: inputElement.selectionEnd || 0,
  };
}

/**
 * 元に戻す列へ、いまの入力を積む。
 *
 * 受け取る: inputElement、shouldCoalesce（連続入力をまとめるか）
 * 返す: なし
 */
function recordSqlUndoSnapshot(inputElement, shouldCoalesce) {
  // 元に戻す／やり直しの適用中は、その操作自体を記録しない
  if (isApplyingSqlUndo) {
    return;
  }
  const snapshot = captureSqlEditorSnapshot(inputElement);
  const lastSnapshot = sqlUndoSnapshotList[sqlUndoSnapshotList.length - 1];
  // 直前と同じ内容なら積まない
  if (
    lastSnapshot &&
    lastSnapshot.text === snapshot.text &&
    lastSnapshot.selectionStart === snapshot.selectionStart &&
    lastSnapshot.selectionEnd === snapshot.selectionEnd
  ) {
    return;
  }
  const nowMs = Date.now();
  // 短い間の連続入力は、1 回の元に戻すにまとめる
  if (shouldCoalesce && lastSnapshot && nowMs - lastSqlUndoRecordAt < SQL_UNDO_COALESCE_MS) {
    lastSqlUndoRecordAt = nowMs;
    return;
  }
  sqlUndoSnapshotList.push(snapshot);
  if (sqlUndoSnapshotList.length > SQL_UNDO_MAX) {
    sqlUndoSnapshotList = sqlUndoSnapshotList.slice(sqlUndoSnapshotList.length - SQL_UNDO_MAX);
  }
  lastSqlUndoRecordAt = nowMs;
}

/**
 * 元に戻す列を空にして、いまの入力からやり直せるようにする。
 *
 * 受け取る: なし
 * 返す: なし
 */
function resetSqlUndoHistory() {
  sqlUndoSnapshotList = [];
  sqlRedoSnapshotList = [];
  lastSqlUndoRecordAt = 0;
}

/**
 * スナップショットの文字と選択範囲をエディタへ戻す。
 *
 * 受け取る: inputElement、snapshot
 * 返す: なし
 */
function applySqlEditorSnapshot(inputElement, snapshot) {
  isApplyingSqlUndo = true;
  inputElement.value = snapshot.text;
  const textLength = snapshot.text.length;
  const nextStart = Math.max(0, Math.min(snapshot.selectionStart, textLength));
  const nextEnd = Math.max(0, Math.min(snapshot.selectionEnd, textLength));
  inputElement.setSelectionRange(nextStart, nextEnd);
  isApplyingSqlUndo = false;
  syncLineNumbers();
  hideSuggest();
  updateHighlight();
  scheduleDraftSave();
}

/**
 * エディタの文字を差し替え、元に戻す用の記録を残す。
 *
 * 受け取る: inputElement、nextText、nextStart、nextEnd
 * 返す: なし
 *
 * 処理の流れ:
 * 1. いまの文字を元に戻す列へ積む
 * 2. やり直し列は空にする
 * 3. 新しい文字とカーソル位置を入れる
 */
function writeSqlEditorText(inputElement, nextText, nextStart, nextEnd) {
  recordSqlUndoSnapshot(inputElement, false);
  sqlRedoSnapshotList = [];
  inputElement.value = nextText;
  const textLength = nextText.length;
  const safeStart = Math.max(0, Math.min(nextStart, textLength));
  const safeEnd = Math.max(0, Math.min(nextEnd, textLength));
  inputElement.setSelectionRange(safeStart, safeEnd);
}

/**
 * 1 つ前の入力に戻す。
 *
 * 受け取る: inputElement
 * 返す: なし
 */
function undoSqlEditor(inputElement) {
  if (!sqlUndoSnapshotList.length) {
    return;
  }
  sqlRedoSnapshotList.push(captureSqlEditorSnapshot(inputElement));
  const snapshot = sqlUndoSnapshotList.pop();
  applySqlEditorSnapshot(inputElement, snapshot);
}

/**
 * 戻した入力をやり直す。
 *
 * 受け取る: inputElement
 * 返す: なし
 */
function redoSqlEditor(inputElement) {
  if (!sqlRedoSnapshotList.length) {
    return;
  }
  sqlUndoSnapshotList.push(captureSqlEditorSnapshot(inputElement));
  const snapshot = sqlRedoSnapshotList.pop();
  applySqlEditorSnapshot(inputElement, snapshot);
}

/**
 * SQL の識別子に使える文字か。
 *
 * 受け取る: oneChar
 * 返す: true / false
 */
function isSqlWordChar(oneChar) {
  return /[A-Za-z0-9_]/.test(oneChar);
}

/**
 * 文字列・コメントの外にある括弧の位置一覧を集める。
 *
 * 受け取る: sqlText
 * 返す: { charIndex, mark } の配列。mark は ( ) [ ]
 */
function collectVisibleBracketList(sqlText) {
  const bracketList = [];
  let charIndex = 0;
  const textLength = sqlText.length;
  while (charIndex < textLength) {
    const currentChar = sqlText.charAt(charIndex);
    const nextChar = charIndex + 1 < textLength ? sqlText.charAt(charIndex + 1) : "";
    // 単引用符の文字列は括弧探索の対象外にする
    if (currentChar === "'") {
      charIndex += 1;
      while (charIndex < textLength) {
        if (sqlText.charAt(charIndex) === "'") {
          if (sqlText.charAt(charIndex + 1) === "'") {
            charIndex += 2;
            continue;
          }
          charIndex += 1;
          break;
        }
        charIndex += 1;
      }
      continue;
    }
    // 二重引用符の識別子も対象外にする
    if (currentChar === '"') {
      charIndex += 1;
      while (charIndex < textLength && sqlText.charAt(charIndex) !== '"') {
        charIndex += 1;
      }
      if (charIndex < textLength) {
        charIndex += 1;
      }
      continue;
    }
    // 行コメントは対象外にする
    if (currentChar === "-" && nextChar === "-") {
      const lineEnd = sqlText.indexOf("\n", charIndex);
      charIndex = lineEnd === -1 ? textLength : lineEnd;
      continue;
    }
    // ブロックコメントは対象外にする
    if (currentChar === "/" && nextChar === "*") {
      const blockEnd = sqlText.indexOf("*/", charIndex + 2);
      charIndex = blockEnd === -1 ? textLength : blockEnd + 2;
      continue;
    }
    // 見える括弧だけ位置を覚える
    if (currentChar === "(" || currentChar === ")" || currentChar === "[" || currentChar === "]") {
      bracketList.push({ charIndex, mark: currentChar });
    }
    charIndex += 1;
  }
  return bracketList;
}

/**
 * 見える括弧ごとに、入れ子の深さを付ける。
 *
 * 受け取る: sqlText
 * 返す: 文字位置 → 深さ（0〜3 を繰り返す）の Map
 *
 * 処理の流れ:
 * 1. 文字列・コメントの外の括弧を集める
 * 2. ( ) と [ ] は別々に深さを数える
 * 3. 開きは今の深さ、閉じは 1 段戻した深さを付ける
 */
function buildBracketDepthByIndexMap(sqlText) {
  const bracketList = collectVisibleBracketList(sqlText);
  const depthByCharIndex = new Map();
  let roundNestLevel = 0;
  let squareNestLevel = 0;
  // 各括弧について、同じ種類の入れ子の深さを覚える
  bracketList.forEach((bracketItem) => {
    // 丸括弧の開きは、今の深さを付けてから一段深くする
    if (bracketItem.mark === "(") {
      depthByCharIndex.set(bracketItem.charIndex, roundNestLevel % BRACKET_DEPTH_CYCLE);
      roundNestLevel += 1;
    } else if (bracketItem.mark === ")") {
      // 丸括弧の閉じは、一段戻した深さ（対の開きと同じ色）を付ける
      roundNestLevel = Math.max(0, roundNestLevel - 1);
      depthByCharIndex.set(bracketItem.charIndex, roundNestLevel % BRACKET_DEPTH_CYCLE);
    } else if (bracketItem.mark === "[") {
      // 角括弧の開きも、丸括弧とは別の深さで色を付ける
      depthByCharIndex.set(bracketItem.charIndex, squareNestLevel % BRACKET_DEPTH_CYCLE);
      squareNestLevel += 1;
    } else if (bracketItem.mark === "]") {
      // 角括弧の閉じは、対の開きと同じ色にする
      squareNestLevel = Math.max(0, squareNestLevel - 1);
      depthByCharIndex.set(bracketItem.charIndex, squareNestLevel % BRACKET_DEPTH_CYCLE);
    }
  });
  return depthByCharIndex;
}

/**
 * カーソル位置の括弧と、対になる括弧の位置を返す。
 *
 * 受け取る: sqlText、cursorPos
 * 返す: { matchIndexList, missIndexList }
 */
function findBracketHighlightIndexes(sqlText, cursorPos) {
  const matchIndexList = [];
  const missIndexList = [];
  const bracketList = collectVisibleBracketList(sqlText);
  if (!bracketList.length) {
    return { matchIndexList, missIndexList };
  }
  let focusIndex = -1;
  // カーソルが乗っている括弧、または直前の括弧を対象にする
  bracketList.forEach((bracketItem) => {
    if (bracketItem.charIndex === cursorPos || bracketItem.charIndex === cursorPos - 1) {
      focusIndex = bracketItem.charIndex;
    }
  });
  if (focusIndex < 0) {
    return { matchIndexList, missIndexList };
  }
  const pairMap = { "(": ")", "[": "]", ")": "(", "]": "[" };
  const focusChar = sqlText.charAt(focusIndex);
  const pairChar = pairMap[focusChar];
  const isOpening = focusChar === "(" || focusChar === "[";
  let depthCount = 0;
  let partnerIndex = -1;
  // 開きなら後ろへ、閉じなら前へ、同じ深さの相手を探す
  if (isOpening) {
    for (let scanIndex = 0; scanIndex < bracketList.length; scanIndex += 1) {
      const scanItem = bracketList[scanIndex];
      if (scanItem.charIndex < focusIndex) {
        continue;
      }
      if (scanItem.mark === focusChar) {
        depthCount += 1;
      } else if (scanItem.mark === pairChar) {
        depthCount -= 1;
        if (depthCount === 0) {
          partnerIndex = scanItem.charIndex;
          break;
        }
      }
    }
  } else {
    for (let scanIndex = bracketList.length - 1; scanIndex >= 0; scanIndex -= 1) {
      const scanItem = bracketList[scanIndex];
      if (scanItem.charIndex > focusIndex) {
        continue;
      }
      if (scanItem.mark === focusChar) {
        depthCount += 1;
      } else if (scanItem.mark === pairChar) {
        depthCount -= 1;
        if (depthCount === 0) {
          partnerIndex = scanItem.charIndex;
          break;
        }
      }
    }
  }
  // 相手がいれば両方を目立たせ、いなければ閉じ忘れとして片方だけ印を付ける
  if (partnerIndex >= 0) {
    matchIndexList.push(focusIndex, partnerIndex);
  } else {
    missIndexList.push(focusIndex);
  }
  return { matchIndexList, missIndexList };
}

/**
 * 予約語・型・別名・コメント・括弧を色分けした SQL 表示用 HTML を作る。
 * 利用者 SQL は必ずエスケープしてから span で包む。
 *
 * 受け取る: sqlText、cursorPos（括弧対応用。省略可）
 * 返す: HTML 文字列
 * 処理の流れ:
 * 1. カーソル位置の対括弧を調べる
 * 2. 括弧の入れ子の深さを付ける
 * 3. 文字列・コメントを先に切り出す
 * 4. 残りの語句を予約語・型・AS のあとの別名に分ける
 * 5. 行頭のスペース・タブに中点と深さ色を付ける
 * 6. 対括弧の印と深さの色を足して HTML にする
 */
function buildHighlightHtml(sqlText, cursorPos) {
  const text = sqlText;
  const textLength = text.length;
  const safeCursorPos = typeof cursorPos === "number" ? cursorPos : -1;
  const bracketMark = findBracketHighlightIndexes(text, safeCursorPos);
  const matchIndexSet = new Set(bracketMark.matchIndexList);
  const missIndexSet = new Set(bracketMark.missIndexList);
  const bracketDepthByCharIndex = buildBracketDepthByIndexMap(text);
  let atLineStart = true;
  let indentColumnCount = 0;

  /**
   * 1 文字を、括弧の深さ色と対括弧印付きで HTML にする。
   */
  function emitCharHtml(charIndex, rawPiece) {
    const escapedPiece = escapeHtml(rawPiece);
    const classNameList = [];
    const bracketDepth = bracketDepthByCharIndex.get(charIndex);
    // 入れ子の深さがある括弧は、階層ごとの色クラスを付ける
    if (typeof bracketDepth === "number") {
      classNameList.push("sql-bracket-depth-" + bracketDepth);
    }
    // カーソル側の対括弧は背景を足す。閉じ忘れは赤にする
    if (matchIndexSet.has(charIndex) && rawPiece.length === 1) {
      classNameList.push("sql-bracket-match");
    } else if (missIndexSet.has(charIndex) && rawPiece.length === 1) {
      classNameList.push("sql-bracket-miss");
    }
    // 印が無い文字はそのまま出す
    if (!classNameList.length) {
      return escapedPiece;
    }
    return '<span class="' + classNameList.join(" ") + '">' + escapedPiece + "</span>";
  }

  /**
   * 範囲を 1 文字ずつ出し、括弧印を乗せる。
   */
  function emitRangeHtml(rangeStart, rangeEnd, className) {
    let rangeHtml = "";
    for (let rangeIndex = rangeStart; rangeIndex < rangeEnd; rangeIndex += 1) {
      rangeHtml += emitCharHtml(rangeIndex, text.charAt(rangeIndex));
    }
    if (!className) {
      return rangeHtml;
    }
    return '<span class="' + className + '">' + rangeHtml + "</span>";
  }

  let outHtml = "";
  let charIndex = 0;
  let expectAliasName = false;
  while (charIndex < textLength) {
    const currentChar = text.charAt(charIndex);
    const nextChar = charIndex + 1 < textLength ? text.charAt(charIndex + 1) : "";
    // 単引用符の文字列はそのまま出す（色は付けない）
    if (currentChar === "'") {
      let quoteEnd = charIndex + 1;
      while (quoteEnd < textLength) {
        if (text.charAt(quoteEnd) === "'") {
          if (text.charAt(quoteEnd + 1) === "'") {
            quoteEnd += 2;
            continue;
          }
          quoteEnd += 1;
          break;
        }
        quoteEnd += 1;
      }
      outHtml += emitRangeHtml(charIndex, quoteEnd, "");
      charIndex = quoteEnd;
      expectAliasName = false;
      atLineStart = false;
      continue;
    }
    // 二重引用符の識別子も文字列として出す
    if (currentChar === '"') {
      let dquoteEnd = charIndex + 1;
      while (dquoteEnd < textLength && text.charAt(dquoteEnd) !== '"') {
        dquoteEnd += 1;
      }
      if (dquoteEnd < textLength) {
        dquoteEnd += 1;
      }
      const quoteClassName = expectAliasName ? "sql-alias" : "";
      outHtml += emitRangeHtml(charIndex, dquoteEnd, quoteClassName);
      charIndex = dquoteEnd;
      expectAliasName = false;
      atLineStart = false;
      continue;
    }
    // 行コメントは緑にする
    if (currentChar === "-" && nextChar === "-") {
      let lineEnd = text.indexOf("\n", charIndex);
      if (lineEnd === -1) {
        lineEnd = textLength;
      }
      outHtml += emitRangeHtml(charIndex, lineEnd, "sql-comment");
      charIndex = lineEnd;
      expectAliasName = false;
      atLineStart = false;
      continue;
    }
    // ブロックコメントも緑にする
    if (currentChar === "/" && nextChar === "*") {
      let blockEnd = text.indexOf("*/", charIndex + 2);
      if (blockEnd === -1) {
        blockEnd = textLength;
      } else {
        blockEnd += 2;
      }
      outHtml += emitRangeHtml(charIndex, blockEnd, "sql-comment");
      charIndex = blockEnd;
      expectAliasName = false;
      atLineStart = false;
      continue;
    }
    // 英数字の語句を予約語・型・関数・別名に分ける
    if (/[A-Za-z_]/.test(currentChar)) {
      let wordEnd = charIndex + 1;
      while (wordEnd < textLength && isSqlWordChar(text.charAt(wordEnd))) {
        wordEnd += 1;
      }
      const wordText = text.slice(charIndex, wordEnd);
      const wordUpper = wordText.toUpperCase();
      let wordClassName = "";
      if (expectAliasName && !isSqlHighlightSpecialWord(wordUpper)) {
        wordClassName = "sql-alias";
        expectAliasName = false;
      } else if (HIGHLIGHT_TYPE_SET.has(wordUpper)) {
        wordClassName = "sql-type";
        expectAliasName = false;
      // COUNT などの関数は予約語と別色にする
      } else if (HIGHLIGHT_FUNCTION_SET.has(wordUpper)) {
        wordClassName = "sql-function";
        expectAliasName = false;
      } else if (HIGHLIGHT_KEYWORD_SET.has(wordUpper)) {
        wordClassName = "sql-keyword";
        expectAliasName = wordUpper === "AS";
      } else {
        expectAliasName = false;
      }
      outHtml += emitRangeHtml(charIndex, wordEnd, wordClassName);
      charIndex = wordEnd;
      atLineStart = false;
      continue;
    }
    // 行頭のスペースは、入力値は空白のまま、見た目だけ中点と深さ色にする
    if (atLineStart && currentChar === " ") {
      const indentDepth = Math.floor(indentColumnCount / 4) % BRACKET_DEPTH_CYCLE;
      outHtml +=
        '<span class="sql-indent-dot sql-indent-depth-' + indentDepth + '"> </span>';
      indentColumnCount += 1;
      charIndex += 1;
      continue;
    }
    // 行頭のタブは、スペース 4 個ぶんの深さとして中点色を付ける
    if (atLineStart && currentChar === "\t") {
      const indentDepth = Math.floor(indentColumnCount / 4) % BRACKET_DEPTH_CYCLE;
      outHtml +=
        '<span class="sql-indent-dot sql-indent-depth-' + indentDepth + '">\t</span>';
      indentColumnCount += 4;
      charIndex += 1;
      continue;
    }
    outHtml += emitCharHtml(charIndex, currentChar);
    // 改行のあとは次の行頭。タブや文字が来たら行頭扱いを終える
    if (currentChar === "\n") {
      atLineStart = true;
      indentColumnCount = 0;
    } else if (currentChar !== " ") {
      atLineStart = false;
    }
    // 空白以外が来たら、AS の直後待ちを取り消す（改行やスペースは待つ）
    if (!/\s/.test(currentChar)) {
      expectAliasName = false;
    }
    charIndex += 1;
  }
  if (text.charAt(textLength - 1) === "\n") {
    outHtml += " ";
  }
  return outHtml;
}

/**
 * ハイライト用 pre を textarea に合わせる。
 *
 * 受け取る: なし
 * 返す: なし
 */
function updateHighlight() {
  const highlightElement = sqlHighlightElement();
  if (!highlightElement) {
    return;
  }
  const inputElement = sqlInputElement();
  highlightElement.innerHTML = buildHighlightHtml(inputElement.value, inputElement.selectionStart);
  highlightElement.scrollTop = inputElement.scrollTop;
  highlightElement.scrollLeft = inputElement.scrollLeft;
}

/**
 * 行番号を SQL の行数に合わせる。
 *
 * 受け取る: なし
 * 返す: なし
 */
function syncLineNumbers() {
  const lineCount = sqlInputElement().value.split("\n").length;
  let lineHtml = "";
  for (let lineNumber = 1; lineNumber <= lineCount; lineNumber += 1) {
    lineHtml += "<div>" + lineNumber + "</div>";
  }
  lineNumsElement().innerHTML = lineHtml;
  lineNumsElement().scrollTop = sqlInputElement().scrollTop;
  updateHighlight();
}

/**
 * Date を曜日やタイムゾーン名なしの文字列にする。
 *
 * 受け取る: dateValue
 * 返す: YYYY-MM-DD または YYYY-MM-DD HH:MM:SS（SQL に書いた壁時計）
 * 処理の流れ:
 * 1. UTC 0 時ちょうどなら DATE（`new Date("2018-04-05")` は UTC 0 時）なので UTC の日付だけ出す
 * 2. 時刻がある TIMESTAMP は PGlite がローカル時刻の Date にしているので、ローカルの日付と時刻を出す
 */
function formatDateCellText(dateValue) {
  const utcTimeIsZero =
    dateValue.getUTCHours() === 0 &&
    dateValue.getUTCMinutes() === 0 &&
    dateValue.getUTCSeconds() === 0 &&
    dateValue.getUTCMilliseconds() === 0;
  // DATE は ISO 日付だけなので UTC 0 時になる。ここをローカルにすると JST では 09:00 が付く
  if (utcTimeIsZero) {
    const yearText = String(dateValue.getUTCFullYear());
    const monthText = String(dateValue.getUTCMonth() + 1).padStart(2, "0");
    const dayText = String(dateValue.getUTCDate()).padStart(2, "0");
    return yearText + "-" + monthText + "-" + dayText;
  }
  // TIMESTAMP は `new Date("2018-04-05 15:30:00")` がローカル時刻。UTC にすると時差分ずれる
  const yearText = String(dateValue.getFullYear());
  const monthText = String(dateValue.getMonth() + 1).padStart(2, "0");
  const dayText = String(dateValue.getDate()).padStart(2, "0");
  const hourText = String(dateValue.getHours()).padStart(2, "0");
  const minuteText = String(dateValue.getMinutes()).padStart(2, "0");
  const secondText = String(dateValue.getSeconds()).padStart(2, "0");
  return yearText + "-" + monthText + "-" + dayText + " " + hourText + ":" + minuteText + ":" + secondText;
}

/**
 * セル表示用 HTML。null は「空」と出す。値はエスケープする。
 *
 * 受け取る: cellValue
 * 返す: HTML 断片
 */
function cellHtml(cellValue) {
  if (cellValue === null || cellValue === undefined) {
    return '<span class="null-cell" aria-label="空の値">-</span>';
  }
  // Date はブラウザの長い日付表記にせず、データ通りの形で出す
  if (cellValue instanceof Date && !Number.isNaN(cellValue.getTime())) {
    return escapeHtml(formatDateCellText(cellValue));
  }
  return escapeHtml(String(cellValue));
}

/**
 * 表の HTML を組み立てる。列名・セルはエスケープする。
 *
 * 受け取る: columnMetaList、rowList
 * 返す: table の HTML
 */
function buildTableHtml(columnMetaList, rowList) {
  let tableHtml = '<table class="data"><thead><tr>';
  columnMetaList.forEach((columnMeta) => {
    const numClass = columnMeta.value_kind === "num" ? "num" : "";
    const typeText = columnMeta.sql_type || "";
    const typeHtml = typeText
      ? '<span class="col-type">' + escapeHtml(typeText) + "</span>"
      : "";
    const indexHtml = columnMeta.is_indexed
      ? '<span class="col-index">index</span>'
      : "";
    tableHtml +=
      '<th scope="col" class="' +
      numClass +
      '">' +
      escapeHtml(columnMeta.column_name) +
      typeHtml +
      indexHtml +
      '<span class="jp">' +
      escapeHtml(columnMeta.label_ja || "") +
      "</span></th>";
  });
  tableHtml += "</tr></thead><tbody>";
  rowList.forEach((rowValues) => {
    tableHtml += "<tr>";
    rowValues.forEach((cellValue, cellIndex) => {
      const columnMeta = columnMetaList[cellIndex] || { value_kind: "txt" };
      const cellClass = columnMeta.value_kind === "num" ? "num" : "txt";
      tableHtml += '<td class="' + cellClass + '">' + cellHtml(cellValue) + "</td>";
    });
    tableHtml += "</tr>";
  });
  tableHtml += "</tbody></table>";
  return tableHtml;
}

/**
 * 左カラムの表タブを描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderTableTabs() {
  const problemItem = currentProblem();
  const tableNameList = Object.keys(problemTableMap(problemItem));
  const tabBoxElement = getElement("tableTabs");
  tabBoxElement.innerHTML = "";
  tableNameList.forEach((tableName) => {
    const tabButton = document.createElement("button");
    tabButton.type = "button";
    tabButton.setAttribute("role", "tab");
    tabButton.setAttribute("aria-selected", tableName === activeTableName ? "true" : "false");
    const labelJa = problemTableMap(problemItem)[tableName].label_ja;
    tabButton.textContent = tableName + "（" + labelJa + "）";
    tabButton.setAttribute("aria-label", tableName + "（" + labelJa + "）のテーブルを表示");
    tabButton.addEventListener("click", () => {
      activeTableName = tableName;
      renderTableTabs();
      renderTable();
    });
    tabBoxElement.appendChild(tabButton);
  });
}

/**
 * CREATE TABLE の括弧内を、列定義ごとに分ける。括弧の中のカンマは切らない。
 *
 * 受け取る: insideText（最初の ( と最後の ) の間）
 * 返す: 列定義の文字列配列
 */
function splitSqlColumnDefinitionList(insideText) {
  const partList = [];
  let currentText = "";
  let parenDepth = 0;
  // 各文字を見て、括弧の外のカンマで列を切る
  for (let charIndex = 0; charIndex < insideText.length; charIndex += 1) {
    const currentChar = insideText.charAt(charIndex);
    // 型の CHAR(8) や NUMERIC(10,2) の括弧の深さだけ数える
    if (currentChar === "(") {
      parenDepth += 1;
    }
    if (currentChar === ")") {
      parenDepth -= 1;
    }
    // 括弧の外のカンマだけが列の区切り
    if (currentChar === "," && parenDepth === 0) {
      partList.push(currentText);
      currentText = "";
    } else {
      currentText += currentChar;
    }
  }
  // 最後の列定義はカンマで終わらないので、残った文字を 1 件として足す
  if (currentText) {
    partList.push(currentText);
  }
  return partList;
}

/**
 * CREATE TABLE 文から、列名と型の対応を読む。
 *
 * 受け取る: createSql
 * 返す: { 列名（小文字）: 型名（CHAR(8) など） }
 * 処理の流れ:
 * 1. 最初の ( から最後の ) までを取り出す
 * 2. カンマで列定義を分ける（型の括弧の中は切らない）
 * 3. 「列名 型」の形だけ対応表に入れる
 */
function parseColumnTypeMapFromCreateSql(createSql) {
  const columnTypeMap = {};
  const openPos = createSql.indexOf("(");
  const closePos = createSql.lastIndexOf(")");
  // 括弧が無い CREATE 文は読めないので空の対応表を返す
  if (openPos < 0 || closePos < 0 || closePos <= openPos) {
    return columnTypeMap;
  }
  const insideText = createSql.slice(openPos + 1, closePos);
  const partList = splitSqlColumnDefinitionList(insideText);
  // 各「列名 型」について対応表へ入れる
  partList.forEach((partText) => {
    const matchList = partText
      .trim()
      .match(
        /^([A-Za-z_][A-Za-z0-9_]*)\s+((?:DOUBLE\s+PRECISION|CHARACTER\s+VARYING|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?)/i
      );
    // 「列名 型」の先頭だけ取れたとき、型を CHAR(8) の形で覚える
    if (matchList) {
      columnTypeMap[matchList[1].toLowerCase()] = formatWrittenSqlTypeForDisplay(matchList[2]);
    }
  });
  return columnTypeMap;
}

/**
 * 列メタに型名を足した新しい配列を作る。
 *
 * 受け取る: columnMetaList、columnTypeMap（列名 → 型）
 * 返す: sql_type 付きの列メタ配列
 */
function withSqlTypeOnColumnMetaList(columnMetaList, columnTypeMap) {
  return columnMetaList.map((columnMeta) => {
    const typeFromMap =
      columnTypeMap[columnMeta.column_name] ||
      columnTypeMap[String(columnMeta.column_name).toLowerCase()] ||
      "";
    return {
      column_name: columnMeta.column_name,
      label_ja: columnMeta.label_ja || "",
      value_kind: columnMeta.value_kind,
      sql_type: typeFromMap,
    };
  });
}

/**
 * 今の表の中身を描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderTable() {
  const problemItem = currentProblem();
  const tableMap = problemTableMap(problemItem);
  const tableDef = tableMap[activeTableName];
  // CREATE TABLE 問など、最初の表が無いときは空の案内を出す
  if (!tableDef) {
    getElement("tableScroll").innerHTML =
      '<p class="result-empty">この問題には最初の表がありません。SQL で表を作ってください。</p>';
    getElement("tableFoot").textContent = "";
    return;
  }
  const columnTypeMap = parseColumnTypeMapFromCreateSql(tableDef.create_sql || "");
  const columnMetaList = withSqlTypeOnColumnMetaList(tableDef.columns, columnTypeMap);
  getElement("tableScroll").innerHTML = buildTableHtml(columnMetaList, tableDef.rows);
  getElement("tableFoot").textContent = "全" + tableDef.rows.length + "件";
}

/**
 * キーワードカード 1 枚を作る。
 *
 * 受け取る: word、isDisabled、kind、insertText（任意）
 * 返す: button 要素
 */
function createKeywordChip(word, isDisabled, kind, insertText) {
  const chipButton = document.createElement("button");
  chipButton.type = "button";
  chipButton.className =
    "kw-chip" + (kind === "col" ? " col-chip" : kind === "op" ? " op-chip" : "");
  if (isDisabled) {
    chipButton.disabled = true;
    chipButton.innerHTML = escapeHtml(word) + '<span class="lock" aria-hidden="true">🔒</span>';
    chipButton.setAttribute("aria-label", word + "（この問題では使いません）");
  } else if (typeof insertText === "string") {
    chipButton.textContent = word;
    chipButton.addEventListener("click", () => {
      insertSymbol(insertText);
    });
  } else {
    chipButton.textContent = word;
    chipButton.addEventListener("click", () => {
      insertWordAtCursor(word);
    });
  }
  return chipButton;
}

/**
 * 実験室の予約語グループを、表示／非表示の保存値つきで読む。
 *
 * 受け取る: なし
 * 返す: { [groupId]: true|false }。無いキーは true
 */
function readKeywordGroupVisibleMap() {
  const visibleMap = {};
  // まだ保存が無いグループは、隠さず表示する
  PLAYGROUND_KEYWORD_GROUP_LIST.forEach((keywordGroup) => {
    visibleMap[keywordGroup.groupId] = true;
  });
  try {
    const savedText = localStorage.getItem(KEYWORD_GROUP_VISIBLE_KEY);
    // 保存が無いときは全部表示のまま返す
    if (!savedText) {
      return visibleMap;
    }
    const savedMap = JSON.parse(savedText);
    // 各グループについて、明示的に OFF なら隠す
    PLAYGROUND_KEYWORD_GROUP_LIST.forEach((keywordGroup) => {
      // false と書いてあるグループだけ隠す。壊れた値は表示のまま
      if (savedMap[keywordGroup.groupId] === false) {
        visibleMap[keywordGroup.groupId] = false;
      }
    });
  } catch (storageError) {
    // JSON が壊れていても、全部表示で続行する
    return visibleMap;
  }
  return visibleMap;
}

/**
 * 予約語グループの表示／非表示を保存する。
 *
 * 受け取る: visibleMap
 * 返す: なし
 */
function saveKeywordGroupVisibleMap(visibleMap) {
  try {
    localStorage.setItem(KEYWORD_GROUP_VISIBLE_KEY, JSON.stringify(visibleMap));
  } catch (storageError) {
    // 保存できなくても、今の画面の表示はそのまま使う
  }
}

/**
 * 実験室の予約語をグループに分けて描く。スイッチでグループを隠せる。
 *
 * 受け取る: reservedBox
 * 返す: なし
 * 処理の流れ:
 * 1. 保存した ON/OFF を読む
 * 2. 各グループのスイッチとチップを作る
 */
function renderPlaygroundReservedGroups(reservedBox) {
  reservedBox.className = "kw-reserved-groups";

  const visibleMap = readKeywordGroupVisibleMap();
  // 操作・条件 → 論理・比較 → 定義・制御 → 型の順でスイッチとチップを置く
  PLAYGROUND_KEYWORD_GROUP_LIST.forEach((keywordGroup) => {
    const groupWrap = document.createElement("div");
    groupWrap.className = "kw-sub-group";

    const switchLabel = document.createElement("label");
    switchLabel.className = "switch-wrap kw-group-switch";

    const nameSpan = document.createElement("span");
    nameSpan.className = "kw-group-name";
    nameSpan.textContent = keywordGroup.groupLabel;

    const switchSpan = document.createElement("span");
    switchSpan.className = "switch";

    const toggleInput = document.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.className = "js-keyword-group-toggle";
    const groupIsOn = visibleMap[keywordGroup.groupId] !== false;
    toggleInput.checked = groupIsOn;
    toggleInput.setAttribute("aria-label", keywordGroup.groupLabel + "の予約語を表示");

    const stateSpan = document.createElement("span");
    stateSpan.className = "kw-group-state";
    stateSpan.textContent = groupIsOn ? "ON" : "OFF";

    const chipsBox = document.createElement("div");
    chipsBox.className = "kw-chips";
    chipsBox.hidden = !groupIsOn;

    // このグループの予約語チップを 1 枚ずつ足す
    keywordGroup.wordList.forEach((word) => {
      chipsBox.appendChild(createKeywordChip(word, false, "kw"));
    });

    toggleInput.addEventListener("change", () => {
      const isOn = toggleInput.checked;
      chipsBox.hidden = !isOn;
      stateSpan.textContent = isOn ? "ON" : "OFF";
      visibleMap[keywordGroup.groupId] = isOn;
      saveKeywordGroupVisibleMap(visibleMap);
    });

    switchSpan.appendChild(toggleInput);
    switchLabel.appendChild(nameSpan);
    switchLabel.appendChild(switchSpan);
    switchLabel.appendChild(stateSpan);
    groupWrap.appendChild(switchLabel);
    groupWrap.appendChild(chipsBox);
    reservedBox.appendChild(groupWrap);
  });
}

/**
 * キーワード帯を今の問題に合わせて描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderKeywords() {
  const keywordBundle = getKeywordBundle();
  const reservedBox = getElement("kwReserved");
  reservedBox.innerHTML = "";
  // 実験室は語が多いので、グループのスイッチで隠せる並びにする
  if (isPlaygroundMode) {
    renderPlaygroundReservedGroups(reservedBox);
  } else {
    reservedBox.className = "kw-chips";
    // この問題で使う予約語を、押せるチップとして並べる
    keywordBundle.keyword_on.forEach((word) => {
      reservedBox.appendChild(createKeywordChip(word, false, "kw"));
    });
    // この問題では使わない語は、灰色のチップとして残す
    keywordBundle.keyword_off.forEach((word) => {
      reservedBox.appendChild(createKeywordChip(word, true, "kw"));
    });
  }
  const operatorBox = getElement("kwOperators");
  operatorBox.innerHTML = "";
  operatorBox.appendChild(createKeywordChip("*", false, "op", "*"));
  operatorBox.appendChild(createKeywordChip(",", false, "op", ", "));
  keywordBundle.operator_on.forEach((word) => {
    if (word === "*" || word === "," || word === ", ") {
      return;
    }
    operatorBox.appendChild(createKeywordChip(word, false, "op"));
  });
  keywordBundle.operator_off.forEach((word) => {
    operatorBox.appendChild(createKeywordChip(word, true, "op"));
  });
  operatorBox.appendChild(createKeywordChip("改行", false, "op", "\n"));
  const columnBox = getElement("kwColumns");
  columnBox.innerHTML = "";
  keywordBundle.columnWordList.forEach((word) => {
    columnBox.appendChild(createKeywordChip(word, false, "col"));
  });
}

/**
 * チップや予測変換で入れる文字列と、カーソルの置き場所を決める。
 *
 * 受け取る: word（入れる語）、afterText（カーソルより後ろ）、leadingSpaceNeeded（前に空白が要るか）
 * 返す: insertText と cursorOffset（insertText 先頭からの文字数）
 *
 * 処理の流れ:
 * 1. 長さを書く型、または COUNT などの関数なら () を足し、カーソルは括弧の中へ置く
 * 2. 型名と関数の後ろには空白を付けない
 * 3. それ以外は、後ろが空白でも ) でも ; でもないとき空白を足す
 */
function buildKeywordInsertPlan(word, afterText, leadingSpaceNeeded) {
  const wordUpper = word.toUpperCase();
  const isTypeName = HIGHLIGHT_TYPE_SET.has(wordUpper);
  const isFunctionName = HIGHLIGHT_FUNCTION_SET.has(wordUpper);
  const needsEmptyParens = TYPE_WITH_LENGTH_SET.has(wordUpper) || isFunctionName;
  const alreadyHasParens = /^\s*\(/.test(afterText);
  let coreText = word;
  let cursorOffset = word.length;
  // 長さ付きの型や関数で、後ろにまだ ( が無いときは () を足す
  if (needsEmptyParens && !alreadyHasParens) {
    coreText = word + "()";
    cursorOffset = word.length + 1;
  }
  let insertText = coreText;
  // 直前が空白でなければ、語の前に空白を 1 個足す
  if (leadingSpaceNeeded) {
    insertText = " " + insertText;
    cursorOffset += 1;
  }
  // 型と関数以外は、続きが空白や閉じ括弧でなければ後ろに空白を足す
  if (!isTypeName && !isFunctionName) {
    if (!/^\s/.test(afterText) && !/^[),;]/.test(afterText)) {
      insertText = insertText + " ";
    }
  }
  return { insertText, cursorOffset };
}

/**
 * 記号をカーソル位置へそのまま入れる。
 *
 * 受け取る: insertText
 * 返す: なし
 */
function insertSymbol(insertText) {
  const inputElement = sqlInputElement();
  const startPos = inputElement.selectionStart || 0;
  const endPos = inputElement.selectionEnd || 0;
  const currentValue = inputElement.value;
  const nextText = currentValue.slice(0, startPos) + insertText + currentValue.slice(endPos);
  const nextPos = startPos + insertText.length;
  writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
  inputElement.focus();
  syncLineNumbers();
  updateSuggest();
  scheduleDraftSave();
}

/**
 * 単語をカーソル位置へ入れる。型と関数は後ろに空白を付けず、() が要る語は括弧も足す。
 *
 * 受け取る: word
 * 返す: なし
 */
function insertWordAtCursor(word) {
  const inputElement = sqlInputElement();
  const startPos = inputElement.selectionStart || 0;
  const endPos = inputElement.selectionEnd || 0;
  const currentValue = inputElement.value;
  const beforeText = currentValue.slice(0, startPos);
  const afterText = currentValue.slice(endPos);
  const leadingSpaceNeeded = Boolean(beforeText && !/\s$/.test(beforeText));
  const insertPlan = buildKeywordInsertPlan(word, afterText, leadingSpaceNeeded);
  const nextText = beforeText + insertPlan.insertText + afterText;
  const nextPos = beforeText.length + insertPlan.cursorOffset;
  writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
  inputElement.focus();
  syncLineNumbers();
  updateSuggest();
  scheduleDraftSave();
}

/**
 * 選んだ範囲を引用符で囲む。すでに囲まれていれば外す。
 *
 * 受け取る: inputElement、quoteChar（' または "）
 * 返す: 囲めた／外せたら true
 *
 * 処理の流れ:
 * 1. 開始と終了が同じなら何もしない
 * 2. 選んだ文字の両端が同じ引用符なら外す
 * 3. 選の直前と直後が同じ引用符なら、外側を外す
 * 4. どれでもなければ前後に引用符を足す
 */
function wrapSelectionWithQuote(inputElement, quoteChar) {
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  // 1 文字も選んでいないときは、普通の入力に任せる
  if (startPos === endPos) {
    return false;
  }
  const currentValue = inputElement.value;
  const selectedText = currentValue.slice(startPos, endPos);
  const charBefore = startPos > 0 ? currentValue.charAt(startPos - 1) : "";
  const charAfter = endPos < currentValue.length ? currentValue.charAt(endPos) : "";
  let nextText = "";
  let nextStart = startPos;
  let nextEnd = endPos;
  // 選んだ文字そのものが引用符で囲まれていれば、囲みを外す
  if (
    selectedText.length >= 2 &&
    selectedText.charAt(0) === quoteChar &&
    selectedText.charAt(selectedText.length - 1) === quoteChar
  ) {
    const innerText = selectedText.slice(1, -1);
    nextText = currentValue.slice(0, startPos) + innerText + currentValue.slice(endPos);
    nextStart = startPos;
    nextEnd = startPos + innerText.length;
  } else if (charBefore === quoteChar && charAfter === quoteChar) {
    // 選択の外側が同じ引用符なら、外側の囲みを外す
    nextText = currentValue.slice(0, startPos - 1) + selectedText + currentValue.slice(endPos + 1);
    nextStart = startPos - 1;
    nextEnd = nextStart + selectedText.length;
  } else {
    const wrappedText = quoteChar + selectedText + quoteChar;
    nextText = currentValue.slice(0, startPos) + wrappedText + currentValue.slice(endPos);
    nextStart = startPos + wrappedText.length;
    nextEnd = nextStart;
  }
  writeSqlEditorText(inputElement, nextText, nextStart, nextEnd);
  inputElement.focus();
  syncLineNumbers();
  hideSuggest();
  updateHighlight();
  scheduleDraftSave();
  return true;
}

/**
 * カーソルが文字列リテラル（文字を ' や " で囲んだ部分）またはコメントの中か。
 *
 * 受け取る: sqlText、cursorPos
 * 返す: true / false
 */
function isSqlCursorInsideStringOrComment(sqlText, cursorPos) {
  const tokenList = tokenizeSqlForFormat(sqlText);
  let scanPos = 0;
  let tokenIndex = 0;
  while (tokenIndex < tokenList.length) {
    const tokenItem = tokenList[tokenIndex];
    const tokenEnd = scanPos + tokenItem.text.length;
    // カーソルがこの語句の端ではなく内側にあるときだけ、種類を見る
    if (cursorPos > scanPos && cursorPos < tokenEnd) {
      return tokenItem.kind === "string" || tokenItem.kind === "comment";
    }
    scanPos = tokenEnd;
    tokenIndex += 1;
  }
  return false;
}

/**
 * 選んだ範囲を ( ) で囲む。すでに両端が ( ) なら外す。
 *
 * 受け取る: inputElement
 * 返す: なし
 */
function wrapSelectionWithRoundParens(inputElement) {
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  const currentValue = inputElement.value;
  const selectedText = currentValue.slice(startPos, endPos);
  const charBefore = startPos > 0 ? currentValue.charAt(startPos - 1) : "";
  const charAfter = endPos < currentValue.length ? currentValue.charAt(endPos) : "";
  let nextText = "";
  let nextStart = startPos;
  let nextEnd = endPos;
  // 選んだ文字そのものが ( ) で囲まれていれば、囲みを外す
  if (
    selectedText.length >= 2 &&
    selectedText.charAt(0) === "(" &&
    selectedText.charAt(selectedText.length - 1) === ")"
  ) {
    const innerText = selectedText.slice(1, -1);
    nextText = currentValue.slice(0, startPos) + innerText + currentValue.slice(endPos);
    nextStart = startPos;
    nextEnd = startPos + innerText.length;
  } else if (charBefore === "(" && charAfter === ")") {
    // 選択の外側が ( ) なら、外側の囲みを外す
    nextText = currentValue.slice(0, startPos - 1) + selectedText + currentValue.slice(endPos + 1);
    nextStart = startPos - 1;
    nextEnd = nextStart + selectedText.length;
  } else {
    const wrappedText = "(" + selectedText + ")";
    nextText = currentValue.slice(0, startPos) + wrappedText + currentValue.slice(endPos);
    nextStart = startPos + 1;
    nextEnd = startPos + 1 + selectedText.length;
  }
  writeSqlEditorText(inputElement, nextText, nextStart, nextEnd);
  inputElement.focus();
  syncLineNumbers();
  hideSuggest();
  updateHighlight();
  scheduleDraftSave();
}

/**
 * ( の対になる ) を入れる、または空の () をまとめて消す。
 *
 * 受け取る: inputElement、keyEvent
 * 返す: 処理したら true（既定の入力を止めた）
 *
 * 処理の流れ:
 * 1. 範囲選択中の ( は、選んだ文字を括弧で囲む
 * 2. 文字列やコメントの中では、対の自動入力をしない
 * 3. ( を押したら () を入れ、カーソルは括弧の中へ置く
 * 4. 次が ) のときに ) を押したら、重ねて入れずにカーソルだけ進める
 * 5. カーソルが空の () の間で Backspace なら、両方消す
 */
function tryApplyRoundParenKey(inputElement, keyEvent) {
  if (keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.altKey || keyEvent.isComposing) {
    return false;
  }
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  const currentValue = inputElement.value;
  // 範囲を選んだ状態の ( は、引用符と同じく囲む／外す
  if (keyEvent.key === "(" && startPos !== endPos) {
    keyEvent.preventDefault();
    wrapSelectionWithRoundParens(inputElement);
    return true;
  }
  if (isSqlCursorInsideStringOrComment(currentValue, startPos)) {
    return false;
  }
  // ( を押したら対の ) も入れ、カーソルは真ん中へ置く
  if (keyEvent.key === "(" && startPos === endPos) {
    keyEvent.preventDefault();
    const nextText = currentValue.slice(0, startPos) + "()" + currentValue.slice(endPos);
    const nextPos = startPos + 1;
    writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
    inputElement.focus();
    syncLineNumbers();
    hideSuggest();
    updateHighlight();
    updateSuggest();
    scheduleDraftSave();
    return true;
  }
  // 次の文字がすでに ) なら、もう一つ入れずにカーソルだけ進める
  if (keyEvent.key === ")" && startPos === endPos && currentValue.charAt(startPos) === ")") {
    keyEvent.preventDefault();
    inputElement.setSelectionRange(startPos + 1, startPos + 1);
    hideSuggest();
    updateHighlight();
    return true;
  }
  // 空の () の間で Backspace なら、開きと閉じをまとめて消す
  if (
    keyEvent.key === "Backspace" &&
    startPos === endPos &&
    startPos > 0 &&
    currentValue.charAt(startPos - 1) === "(" &&
    currentValue.charAt(startPos) === ")"
  ) {
    keyEvent.preventDefault();
    const nextText = currentValue.slice(0, startPos - 1) + currentValue.slice(startPos + 1);
    const nextPos = startPos - 1;
    writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
    inputElement.focus();
    syncLineNumbers();
    hideSuggest();
    updateHighlight();
    updateSuggest();
    scheduleDraftSave();
    return true;
  }
  return false;
}

/**
 * 予測変換ボックスが見えているか。
 *
 * 受け取る: なし
 * 返す: true / false
 */
function isSuggestVisible() {
  return getElement("suggestBox").classList.contains("show") && suggestCandidateList.length > 0;
}

/**
 * 予測変換を隠す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function hideSuggest() {
  const boxElement = getElement("suggestBox");
  boxElement.classList.remove("show");
  boxElement.innerHTML = "";
  suggestCandidateList = [];
  suggestActiveIndex = 0;
  sqlInputElement().removeAttribute("aria-activedescendant");
}

/**
 * カーソル直前の英単語を取る。
 *
 * 受け取る: なし
 * 返す: 単語（無ければ空文字）
 */
function currentTypedWord() {
  const cursorPos = sqlInputElement().selectionStart || 0;
  const beforeText = sqlInputElement().value.slice(0, cursorPos);
  const matchResult = beforeText.match(/[A-Za-z_][A-Za-z0-9_.]*$/);
  if (matchResult) {
    return matchResult[0];
  }
  return "";
}

/**
 * 予測変換の選択位置を動かす。
 *
 * 受け取る: nextIndex
 * 返す: なし
 */
function setSuggestIndex(nextIndex) {
  if (!suggestCandidateList.length) {
    return;
  }
  suggestActiveIndex =
    ((nextIndex % suggestCandidateList.length) + suggestCandidateList.length) %
    suggestCandidateList.length;
  const boxElement = getElement("suggestBox");
  const optionButtonList = boxElement.querySelectorAll("button");
  for (let optionIndex = 0; optionIndex < optionButtonList.length; optionIndex += 1) {
    const isActive = optionIndex === suggestActiveIndex;
    optionButtonList[optionIndex].classList.toggle("active", isActive);
    optionButtonList[optionIndex].setAttribute("aria-selected", isActive ? "true" : "false");
    if (isActive) {
      sqlInputElement().setAttribute("aria-activedescendant", optionButtonList[optionIndex].id);
      if (optionButtonList[optionIndex].scrollIntoView) {
        optionButtonList[optionIndex].scrollIntoView({ block: "nearest" });
      }
    }
  }
}

/**
 * textarea 内のキャレット位置をミラーで測る。
 *
 * 受け取る: なし
 * 返す: { left, top }
 */
function getCaretCoords() {
  const mirrorElement = getElement("sqlMirror");
  if (!mirrorElement) {
    return { left: 8, top: 28 };
  }
  const cursorPos = sqlInputElement().selectionStart || 0;
  const beforeText = sqlInputElement().value.slice(0, cursorPos);
  mirrorElement.textContent = "";
  mirrorElement.appendChild(document.createTextNode(beforeText));
  const markerElement = document.createElement("span");
  markerElement.textContent = "\u200b";
  mirrorElement.appendChild(markerElement);
  const leftPx = markerElement.offsetLeft - sqlInputElement().scrollLeft;
  const topPx = markerElement.offsetTop - sqlInputElement().scrollTop;
  return { left: leftPx, top: topPx };
}

/**
 * 予測変換ボックスをキャレットの近くへ置く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function positionSuggest() {
  const boxElement = getElement("suggestBox");
  if (!boxElement.classList.contains("show")) {
    return;
  }
  const coords = getCaretCoords();
  const containerElement = boxElement.parentElement;
  const containerWidth = containerElement.clientWidth;
  const containerHeight = containerElement.clientHeight;
  const lineHeightPx = 22.4;
  boxElement.style.left = "0px";
  boxElement.style.top = "0px";
  const boxWidth = boxElement.offsetWidth;
  const boxHeight = boxElement.offsetHeight;
  let leftPx = coords.left;
  let topPx = coords.top + lineHeightPx + 4;
  if (leftPx + boxWidth > containerWidth - 8) {
    leftPx = Math.max(8, containerWidth - boxWidth - 8);
  }
  if (leftPx < 8) {
    leftPx = 8;
  }
  if (topPx + boxHeight > containerHeight - 4) {
    const topAbove = coords.top - boxHeight - 4;
    topPx = topAbove >= 4 ? topAbove : Math.max(4, containerHeight - boxHeight - 4);
  }
  boxElement.style.left = leftPx + "px";
  boxElement.style.top = topPx + "px";
}

/**
 * 候補語で今の単語を置き換える。型と関数は後ろ空白なし、() が要る語は括弧も足す。
 *
 * 受け取る: candidateWord
 * 返す: なし
 *
 * 処理の流れ:
 * 1. カーソル直前の単語の開始位置を取る
 * 2. 型・予約語の入れ方を決めて置き換える
 * 3. カーソルを置き、予測変換を閉じる
 */
function completeTypedWord(candidateWord) {
  const inputElement = sqlInputElement();
  const cursorPos = inputElement.selectionStart || 0;
  const typedWord = currentTypedWord();
  const replaceStart = cursorPos - typedWord.length;
  const currentValue = inputElement.value;
  const afterText = currentValue.slice(cursorPos);
  const insertPlan = buildKeywordInsertPlan(candidateWord, afterText, false);
  const nextText = currentValue.slice(0, replaceStart) + insertPlan.insertText + afterText;
  const nextPos = replaceStart + insertPlan.cursorOffset;
  writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
  inputElement.focus();
  syncLineNumbers();
  hideSuggest();
  scheduleDraftSave();
}

/**
 * 入力中の単語から予測変換を更新する。
 *
 * 受け取る: なし
 * 返す: なし
 */
function updateSuggest() {
  if (!getElement("suggestToggle").checked) {
    hideSuggest();
    return;
  }
  if (document.activeElement !== sqlInputElement()) {
    hideSuggest();
    return;
  }
  const typedWord = currentTypedWord();
  if (typedWord.length < 2) {
    hideSuggest();
    return;
  }
  const keywordBundle = getKeywordBundle();
  const candidatePool = [];
  function pushUnique(wordList) {
    wordList.forEach((word) => {
      if (candidatePool.indexOf(word) < 0) {
        candidatePool.push(word);
      }
    });
  }
  pushUnique(keywordBundle.keyword_on);
  pushUnique(keywordBundle.operator_on);
  pushUnique(keywordBundle.columnWordList);
  pushUnique(collectAliasDottedColumnWords(sqlInputElement().value));
  // 色分けしている型名は、チップに無い語（INT など）も候補にする
  pushUnique(Array.from(HIGHLIGHT_TYPE_SET));
  const letterPool = candidatePool.filter((word) => /^[A-Za-z_]/.test(word));
  const typedUpper = typedWord.toUpperCase();
  const hitList = letterPool
    .filter((candidate) => {
      return candidate.toUpperCase().indexOf(typedUpper) === 0 && candidate.toUpperCase() !== typedUpper;
    })
    .slice(0, 8);
  if (!hitList.length) {
    hideSuggest();
    return;
  }
  suggestCandidateList = hitList;
  suggestActiveIndex = 0;
  const boxElement = getElement("suggestBox");
  boxElement.innerHTML = "";
  hitList.forEach((candidate, optionIndex) => {
    const optionButton = document.createElement("button");
    optionButton.type = "button";
    optionButton.textContent = candidate;
    optionButton.id = "suggest-opt-" + optionIndex;
    optionButton.setAttribute("role", "option");
    optionButton.setAttribute("aria-selected", optionIndex === 0 ? "true" : "false");
    if (optionIndex === 0) {
      optionButton.classList.add("active");
    }
    optionButton.addEventListener("mousedown", (mouseEvent) => {
      mouseEvent.preventDefault();
      suggestActiveIndex = optionIndex;
      completeTypedWord(candidate);
    });
    optionButton.addEventListener("mouseenter", () => {
      setSuggestIndex(optionIndex);
    });
    boxElement.appendChild(optionButton);
  });
  boxElement.classList.add("show");
  sqlInputElement().setAttribute("aria-activedescendant", "suggest-opt-0");
  positionSuggest();
}

/**
 * 左カラムのタブを切り替える。
 *
 * 受け取る: tabName（table / run / expected）
 * 返す: なし
 */
function switchOuterTab(tabName) {
  outerTabName = tabName;
  getElement("outerTabTable").setAttribute("aria-selected", tabName === "table" ? "true" : "false");
  getElement("outerTabRun").setAttribute("aria-selected", tabName === "run" ? "true" : "false");
  getElement("outerTabExpected").setAttribute("aria-selected", tabName === "expected" ? "true" : "false");
  getElement("outerPaneTable").hidden = tabName !== "table";
  getElement("outerPaneRun").hidden = tabName !== "run";
  getElement("outerPaneExpected").hidden = tabName !== "expected";
  if (tabName === "expected") {
    renderExpected();
  }
}

/**
 * 結果列の日本語ラベルを問題定義から探す。
 *
 * 受け取る: problemItem、columnName
 * 返す: 日本語ラベル（無ければ空）
 */
function japaneseLabelForColumn(problemItem, columnName) {
  let foundLabel = "";
  Object.keys(problemTableMap(problemItem)).forEach((tableName) => {
    problemTableMap(problemItem)[tableName].columns.forEach((column) => {
      if (column.column_name === columnName) {
        foundLabel = column.label_ja;
      }
    });
  });
  return foundLabel;
}

/**
 * 実行結果の列メタを作る。
 *
 * 受け取る: problemItem、columnNameList、rowValueList
 * 返す: columns 形式の配列
 */
function columnMetaFromResult(problemItem, columnNameList, rowValueList) {
  return columnNameList.map((columnName, columnIndex) => {
    const sampleValue = rowValueList.length ? rowValueList[0][columnIndex] : null;
    const valueKind = typeof sampleValue === "number" ? "num" : "txt";
    return {
      column_name: columnName,
      label_ja: japaneseLabelForColumn(problemItem, columnName),
      value_kind: valueKind,
    };
  });
}

/**
 * 実行結果エリアを空にする。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderResultEmpty() {
  getElement("resultBody").innerHTML = '<p class="result-empty">まだ実行結果がありません</p>';
  getElement("liveRegion").textContent = "";
}

/**
 * 想定結果タブを描く。サンドボックスは判定しない旨を出す。
 *
 * 受け取る: なし
 * 返す: なし（async 内部）
 */
function renderExpected() {
  const bodyElement = getElement("expectedBody");
  if (!bodyElement) {
    return;
  }
  if (isPlaygroundMode) {
    bodyElement.innerHTML =
      '<p class="result-empty">SQL実験室では正解判定をしません。作った表は左の「テーブル情報」で確認できます。</p>';
    return;
  }
  const problemItem = currentProblem();
  if (!problemItem.judge_enabled) {
    bodyElement.innerHTML =
      '<p class="result-empty">自由実験では正解判定をしません。実行結果タブで、書いた SQL の結果だけを確認できます。</p>';
    return;
  }
  if (!engineIsReady) {
    const status = getEngineStatus();
    const waitMessage = status.errorMessage
      ? "SQLの実行部品（PGlite）を読み込めませんでした。ページを開き直してください。"
      : "SQLの実行部品を読み込んでいます。このまま少し待つと、ここに想定結果が表示されます。";
    bodyElement.innerHTML = '<p class="result-empty">' + escapeHtml(waitMessage) + "</p>";
    return;
  }
  if (expectedHtmlCache[problemItem.problem_id]) {
    bodyElement.innerHTML = expectedHtmlCache[problemItem.problem_id];
    return;
  }
  runProblemSqlWithSnapshots(problemTableMap(problemItem), problemItem.model_sql)
    .then((modelSnapshot) => {
      const expectedHtml = buildExpectedHtmlFromSnapshot(problemItem, modelSnapshot);
      expectedHtmlCache[problemItem.problem_id] = expectedHtml;
      if (currentProblem().problem_id === problemItem.problem_id) {
        bodyElement.innerHTML = expectedHtml;
      }
    })
    .catch((runError) => {
      bodyElement.innerHTML =
        '<p class="result-empty">' + escapeHtml(String(runError.message || runError)) + "</p>";
    });
}

/**
 * 想定結果タブ用の HTML を、判定方式に合わせて作る。
 *
 * 受け取る: problemItem、modelSnapshot
 * 返す: HTML 文字列
 * 処理の流れ:
 * 1. table_state なら実行後の全表を出す
 * 2. catalog なら表・VIEW・索引の定義を出す（結果表があれば続ける）
 * 3. それ以外は今までの結果表を出す
 */
function buildExpectedHtmlFromSnapshot(problemItem, modelSnapshot) {
  const judgeMode = problemJudgeModeOf(problemItem);
  // INSERT / UPDATE / DELETE は結果表が空になりやすいので、実行後の全表を見せる
  if (judgeMode === "table_state") {
    return buildTableStateExpectedHtml(problemItem, modelSnapshot.tableStateMap);
  }
  // CREATE / ALTER は定義の一覧を見せる
  if (judgeMode === "catalog") {
    let catalogHtml = buildCatalogExpectedHtml(modelSnapshot.catalogSnapshot);
    if ((modelSnapshot.columnNameList || []).length) {
      catalogHtml += buildResultSetExpectedHtml(
        problemItem,
        modelSnapshot.columnNameList,
        modelSnapshot.rowValueList
      );
    }
    return catalogHtml;
  }
  return buildResultSetExpectedHtml(
    problemItem,
    modelSnapshot.columnNameList,
    modelSnapshot.rowValueList
  );
}

/**
 * 結果表の想定 HTML を作る。
 *
 * 受け取る: problemItem、columnNameList、rowValueList
 * 返す: HTML 文字列
 */
function buildResultSetExpectedHtml(problemItem, columnNameList, rowValueList) {
  const safeColumnList = columnNameList || [];
  const safeRowList = rowValueList || [];
  const columnMetaList = columnMetaFromResult(problemItem, safeColumnList, safeRowList);
  let expectedHtml = '<p class="result-meta" style="margin:0 0 10px">' + safeRowList.length + "行</p>";
  if (safeColumnList.length) {
    expectedHtml += buildTableHtml(columnMetaList, safeRowList);
  } else {
    expectedHtml += '<p class="result-empty">結果の行はありませんでした。</p>';
  }
  return expectedHtml;
}

/**
 * 実行後の全表を、想定結果として並べる。
 *
 * 受け取る: problemItem、tableStateMap
 * 返す: HTML 文字列
 */
function buildTableStateExpectedHtml(problemItem, tableStateMap) {
  const tableNameList = Object.keys(tableStateMap || {}).sort();
  let expectedHtml = '<p class="result-meta" style="margin:0 0 10px">実行後の表</p>';
  // 表が1つも無いときは空の案内だけ出す
  if (!tableNameList.length) {
    expectedHtml += '<p class="result-empty">表はありませんでした。</p>';
    return expectedHtml;
  }
  // 各表について見出しと中身の表を足す
  tableNameList.forEach((tableName) => {
    const tableState = tableStateMap[tableName];
    expectedHtml += "<h3>" + escapeHtml(tableName) + "</h3>";
    expectedHtml += buildResultSetExpectedHtml(
      problemItem,
      tableState.columnNameList,
      tableState.rowValueList
    );
  });
  return expectedHtml;
}

/**
 * 表・VIEW・索引・外部キーの定義を、想定結果として並べる。
 *
 * 受け取る: catalogSnapshot
 * 返す: HTML 文字列
 */
function buildCatalogExpectedHtml(catalogSnapshot) {
  const objectList = (catalogSnapshot && catalogSnapshot.objectList) || [];
  const columnList = (catalogSnapshot && catalogSnapshot.columnList) || [];
  const indexList = (catalogSnapshot && catalogSnapshot.indexList) || [];
  const foreignKeyList = (catalogSnapshot && catalogSnapshot.foreignKeyList) || [];
  let expectedHtml = '<p class="result-meta" style="margin:0 0 10px">実行後の定義</p>';
  // 各表・VIEW について列名と型を1行で出す
  objectList.forEach((objectItem) => {
    const kindLabel = objectItem.objectKind === "view" ? "VIEW" : "表";
    const objectColumnList = columnList.filter(
      (columnItem) => columnItem.objectName === objectItem.objectName
    );
    const columnText = objectColumnList
      .map((columnItem) => columnItem.columnName + " " + columnItem.typeName)
      .join(", ");
    expectedHtml +=
      "<p>" +
      escapeHtml(kindLabel) +
      " " +
      escapeHtml(objectItem.objectName) +
      "（" +
      escapeHtml(columnText) +
      "）</p>";
  });
  // 各索引を1行で出す
  indexList.forEach((indexItem) => {
    expectedHtml +=
      "<p>索引 " +
      escapeHtml(indexItem.indexName) +
      "（" +
      escapeHtml(indexItem.tableName) +
      "）</p>";
  });
  // 各外部キーを1行で出す
  foreignKeyList.forEach((foreignKeyItem) => {
    expectedHtml +=
      "<p>外部キー " +
      escapeHtml(foreignKeyItem.tableName) +
      "." +
      escapeHtml(foreignKeyItem.columnName) +
      " → " +
      escapeHtml(foreignKeyItem.referencedTableName) +
      "</p>";
  });
  return expectedHtml;
}

/**
 * 解答例ボックスの HTML。模範 SQL はエスケープする。
 *
 * 受け取る: なし
 * 返す: HTML 文字列
 */
function answerBoxHtml() {
  const problemItem = currentProblem();
  if (!problemItem.model_sql) {
    return "";
  }
  return (
    '<div class="answer-box" id="answerBox"><h3>解答例</h3><pre>' +
    escapeHtml(problemItem.model_sql) +
    "</pre></div>"
  );
}

/**
 * 解答例の開閉ボタンを結ぶ。
 *
 * 受け取る: なし
 * 返す: なし
 */
function bindAnswerToggle() {
  const toggleButton = getElement("toggleAnswer");
  const answerBox = getElement("answerBox");
  if (toggleButton && answerBox) {
    toggleButton.addEventListener("click", () => {
      const isShown = answerBox.classList.toggle("show");
      toggleButton.textContent = isShown ? "解答例を隠す" : "解答例を見る";
    });
  }
}

/**
 * クリップボードへ書き、ボタン表示を一時的に変える。
 *
 * 受け取る: buttonElement、textToCopy、doneLabel
 * 返す: なし
 */
function copyWithFeedback(buttonElement, textToCopy, doneLabel) {
  function showDone() {
    const originalLabel = buttonElement.getAttribute("data-orig") || buttonElement.textContent;
    buttonElement.setAttribute("data-orig", originalLabel);
    buttonElement.textContent = doneLabel;
    setTimeout(() => {
      buttonElement.textContent = originalLabel;
    }, 1600);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(textToCopy).then(showDone).catch(() => {
      fallbackCopy(textToCopy);
      showDone();
    });
  } else {
    fallbackCopy(textToCopy);
    showDone();
  }
}

/**
 * clipboard API が無いときのコピー。
 *
 * 受け取る: textToCopy
 * 返す: なし
 */
function fallbackCopy(textToCopy) {
  const helperArea = document.createElement("textarea");
  helperArea.value = textToCopy;
  helperArea.style.position = "fixed";
  helperArea.style.opacity = "0";
  document.body.appendChild(helperArea);
  helperArea.select();
  try {
    document.execCommand("copy");
  } catch (copyError) {
    // コピー失敗時は何もしない（ボタン表示は呼び出し側）
  }
  document.body.removeChild(helperArea);
}

/**
 * 実行結果をタブ区切りでコピーする。
 *
 * 受け取る: buttonElement
 * 返す: なし
 */
function copyExcel(buttonElement) {
  if (!lastRunSnapshot || !lastRunSnapshot.columnNameList) {
    return;
  }
  const lineList = [lastRunSnapshot.columnNameList.join("\t")];
  lastRunSnapshot.rowValueList.forEach((rowValues) => {
    lineList.push(
      rowValues
        .map((cellValue) => {
          if (cellValue === null) {
            return "";
          }
          return String(cellValue);
        })
        .join("\t")
    );
  });
  copyWithFeedback(buttonElement, lineList.join("\n"), "コピーしました");
}

/**
 * カタログのセル値を、コピー文用の短い文字列にする。
 *
 * 受け取る: cellValue
 * 返す: NULL / 日付文字列 / その他の文字
 */
function formatCatalogCellText(cellValue) {
  // 空の値は SQL と同じく NULL と書く
  if (cellValue === null || cellValue === undefined) {
    return "NULL";
  }
  // Date は画面と同じ YYYY-MM-DD の形にする
  if (cellValue instanceof Date && !Number.isNaN(cellValue.getTime())) {
    return formatDateCellText(cellValue);
  }
  return String(cellValue);
}

/**
 * 列の PRIMARY KEY / UNIQUE / index / NOT NULL をコピー用の語にする。
 *
 * 受け取る: columnDetail
 * 返す: 先頭スペース付きの制約語。無いときは空文字
 */
function formatPlaygroundColumnConstraintText(columnDetail) {
  const constraintWordList = [];
  // 主キーが一番大事なので、UNIQUE や index より先に出す
  if (columnDetail.isPrimaryKey) {
    constraintWordList.push("PRIMARY KEY");
  } else if (columnDetail.isUnique) {
    // 主キーではないが一意な列
    constraintWordList.push("UNIQUE");
  } else if (columnDetail.isIndexed) {
    // 一意ではない索引が付いている列
    constraintWordList.push("index");
  }
  // NULL を入れられない列は NOT NULL と書く
  if (!columnDetail.isNullable) {
    constraintWordList.push("NOT NULL");
  }
  // 制約が無い列は、型名だけで終わる
  if (!constraintWordList.length) {
    return "";
  }
  return "  " + constraintWordList.join("  ");
}

/**
 * 実験室の表カタログを、AI 用コピー文の行に足す。
 *
 * 受け取る: partList、catalogItemList
 * 返す: なし（partList を書き換える）
 */
function appendPlaygroundCatalogLines(partList, catalogItemList) {
  partList.push("テーブル情報:");
  // 各表・VIEW について、列と先頭行を足す
  catalogItemList.forEach((catalogItem) => {
    let headingText = catalogItem.objectName;
    // VIEW は名前の後ろに (VIEW) を付けて表と区別する
    if (catalogItem.objectKind === "view") {
      headingText += " (VIEW)";
    }
    partList.push(headingText);
    // この表だけ列が読めなかったときは、名前だけ残す
    if (catalogItem.lookupFailed) {
      partList.push("（列情報を読めませんでした）");
      partList.push("");
      return;
    }
    catalogItem.columnDetailList.forEach((columnDetail) => {
      const typeText = columnDetail.typeName || "";
      const constraintText = formatPlaygroundColumnConstraintText(columnDetail);
      partList.push(
        "- " + columnDetail.columnName + (typeText ? " " + typeText : "") + constraintText
      );
    });
    const sampleRowList = catalogItem.sampleRowValueList || [];
    // 行が無いときは、空だと分かる一文にする
    if (!sampleRowList.length) {
      partList.push("先頭3行: （行がありません）");
    } else {
      // 先頭最大 3 行を表形式で出す
      partList.push("先頭3行:");
      partList.push((catalogItem.columnNameList || []).join(" | "));
      sampleRowList.forEach((rowValues) => {
        partList.push(rowValues.map(formatCatalogCellText).join(" | "));
      });
      partList.push("（全" + catalogItem.totalRowCount + "行中 " + sampleRowList.length + "行）");
    }
    partList.push("");
  });
}

/**
 * 実験室の AI 用文を組み立ててコピーする。
 *
 * 受け取る: buttonElement
 * 返す: なし（async）
 * 処理の流れ:
 * 1. ボタンを「コピー中…」にして二重押しを防ぐ
 * 2. カタログを読む。失敗したら表名一覧だけにする
 * 3. SQL とエラーを足してクリップボードへ書く
 */
async function copyPlaygroundAiPrompt(buttonElement) {
  const originalLabel = buttonElement.getAttribute("data-orig") || buttonElement.textContent;
  buttonElement.setAttribute("data-orig", originalLabel);
  buttonElement.disabled = true;
  buttonElement.textContent = "コピー中…";
  const partList = [];
  partList.push("ブラウザの PostgreSQL（PGlite）で SQL を自由に書いています。ヒントをください。");
  partList.push("");
  try {
    const catalogItemList = await readPlaygroundAiCatalog();
    // 表も VIEW も無いときは、名前一覧の空メッセージにする
    if (!catalogItemList.length) {
      partList.push("いまある表: （まだありません）");
      partList.push("");
    } else {
      // 表があるときは、列と先頭行をコピー文へ足す
      appendPlaygroundCatalogLines(partList, catalogItemList);
    }
  } catch (catalogError) {
    // カタログ全体が取れなくても、画面が覚えている表名だけは載せる
    const objectLabelList = playgroundObjectList.map((objectItem) => {
      // VIEW は名前の後ろに (VIEW) を付けて表と区別する
      if (objectItem.objectKind === "view") {
        return objectItem.objectName + " (VIEW)";
      }
      return objectItem.objectName;
    });
    partList.push("いまある表: " + (objectLabelList.join(", ") || "（まだありません）"));
    partList.push("");
  }
  partList.push(sqlInputElement().value.trim() || "（まだ書いていません）");
  // 直前の実行がエラーなら、その文も載せる
  if (lastRunSnapshot && lastRunSnapshot.kind === "error") {
    partList.push("エラー：" + lastRunSnapshot.message);
  }
  buttonElement.disabled = false;
  copyWithFeedback(buttonElement, partList.join("\n"), "コピーしました");
}

/**
 * AI に貼る用の文を組み立ててコピーする。
 *
 * 受け取る: buttonElement
 * 返す: なし（async。実験室はカタログ取得を待つ）
 */
async function copyAiPrompt(buttonElement) {
  // 実験室は表の列と先頭行を足すので、カタログ読みを待つ
  if (isPlaygroundMode) {
    await copyPlaygroundAiPrompt(buttonElement);
    return;
  }
  const partList = [];
  const problemItem = currentProblem();
  partList.push("SQLの問題でつまずいています。ヒントをください（答えそのものではなく、考え方のヒントをお願いします）。");
  partList.push("");
  partList.push(problemItem.prompt_text);
  partList.push(problemItem.hint_text);
  if (problemItem.chapter_number) {
    partList.push("参考にする本の章: 第" + problemItem.chapter_number + "章");
  }
  partList.push("");
  Object.keys(problemTableMap(problemItem)).forEach((tableName) => {
    const tableDef = problemTableMap(problemItem)[tableName];
    partList.push(tableDef.create_sql);
    tableDef.rows.forEach((rowValues) => {
      const valueSql = rowValues
        .map((cellValue) => {
          if (cellValue === null) {
            return "NULL";
          }
          if (typeof cellValue === "number") {
            return String(cellValue);
          }
          return "'" + String(cellValue).replace(/'/g, "''") + "'";
        })
        .join(", ");
      partList.push("INSERT INTO " + tableName + " VALUES (" + valueSql + ");");
    });
    partList.push("");
  });
  partList.push(sqlInputElement().value.trim() || "（まだ書いていません）");
  partList.push("");
  if (lastRunSnapshot) {
    if (lastRunSnapshot.kind === "error") {
      partList.push("エラー：" + lastRunSnapshot.message);
    } else {
      partList.push(
        lastRunSnapshot.kind === "ok"
          ? "正解と判定されました"
          : lastRunSnapshot.kind === "sandbox"
            ? "自由実験のため判定していません"
            : "実行できましたが、想定結果と違うと判定されました"
      );
      if (lastRunSnapshot.columnNameList && lastRunSnapshot.columnNameList.length) {
        partList.push(lastRunSnapshot.columnNameList.join(" | "));
        lastRunSnapshot.rowValueList.forEach((rowValues) => {
          partList.push(
            rowValues
              .map((cellValue) => {
                if (cellValue === null) {
                  return "NULL";
                }
                return String(cellValue);
              })
              .join(" | ")
          );
        });
      }
    }
  } else {
    partList.push("まだ実行していません");
  }
  copyWithFeedback(buttonElement, partList.join("\n"), "コピーしました");
}

/**
 * AI ヒントボタンを結ぶ。
 *
 * 受け取る: なし
 * 返す: なし
 */
function bindAiHint() {
  const hintButton = getElement("aiHintBtn");
  if (hintButton) {
    hintButton.addEventListener("click", () => {
      copyAiPrompt(hintButton);
    });
  }
}

/**
 * 「直前の表に戻す」を、スナップショットがあるときだけ出す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function syncPlaygroundSafetyButtons() {
  const undoButton = getElement("undoPlaygroundBtn");
  // ボタンが無い・実験室以外では出さない
  if (!undoButton) {
    return;
  }
  undoButton.hidden = !isPlaygroundMode || !hasPlaygroundSafetySnapshot();
}

/**
 * 実験室と問題演習で、バーやタブの出し分けをする。
 *
 * 受け取る: isOn（実験室なら true）
 * 返す: なし
 */
function applyPlaygroundChrome(isOn) {
  isPlaygroundMode = isOn;
  getElement("hintToggle").hidden = isOn;
  getElement("openProgress").hidden = isOn;
  getElement("resetPlaygroundBtn").hidden = !isOn;
  const worldLoadElement = getElement("playgroundWorldLoad");
  // 世界データが読めていて実験室のときだけ、表を入れる選択を出す
  if (worldLoadElement) {
    worldLoadElement.hidden = !isOn || playgroundWorldList.length === 0;
  }
  syncPlaygroundSafetyButtons();
  getElement("outerTabExpected").hidden = isOn;
  getElement("levelBadge").hidden = false;
  // 実験室ではヒント・想定結果・進捗をしまい、練習用の表と消すボタンを出す
  if (isOn) {
    getElement("hintRow").hidden = true;
    getElement("levelBadge").textContent = "実験室";
    getElement("levelBadge").setAttribute("data-rank", "自由実験");
    if (outerTabName === "expected") {
      switchOuterTab("table");
    }
  }
}

/**
 * 実験室の左カラムに、いまある表と VIEW を描く。
 *
 * 受け取る: なし
 * 返す: なし（async）
 */
async function renderPlaygroundTables() {
  const tabBoxElement = getElement("tableTabs");
  const scrollElement = getElement("tableScroll");
  const footElement = getElement("tableFoot");
  try {
    playgroundObjectList = await listPlaygroundObjectList();
    playgroundTableNameList = playgroundObjectList.map((objectItem) => objectItem.objectName);
  } catch (listError) {
    playgroundObjectList = [];
    playgroundTableNameList = [];
    playgroundTableColumnList = [];
    tabBoxElement.innerHTML = "";
    scrollElement.innerHTML =
      '<p class="result-empty">' + escapeHtml(String(listError.message || listError)) + "</p>";
    footElement.textContent = "";
    renderKeywords();
    return;
  }
  // 列一覧が取れなくても、表タブの描画は続ける
  try {
    playgroundTableColumnList = await listPlaygroundTableColumnList();
  } catch (columnListError) {
    // 列名が取れなくても、表タブは出せるように空配列にする
    playgroundTableColumnList = [];
  }
  tabBoxElement.innerHTML = "";
  // 表も VIEW も無いときは作り方だけ案内する
  if (!playgroundObjectList.length) {
    activePlaygroundTableName = null;
    scrollElement.innerHTML =
      '<p class="result-empty">まだ表も VIEW もありません。上の「練習用の表を入れる」で問題と同じ形の表を入れるか、エディタに CREATE TABLE または CREATE VIEW を書いて「実行」してください。</p>';
    footElement.textContent = "表・VIEW 0 件";
    renderKeywords();
    return;
  }
  if (
    !activePlaygroundTableName ||
    playgroundTableNameList.indexOf(activePlaygroundTableName) < 0
  ) {
    activePlaygroundTableName = playgroundTableNameList[0];
  }
  // 各表・VIEW のタブを並べ、押した対象の中身を左に出す
  playgroundObjectList.forEach((objectItem) => {
    const objectName = objectItem.objectName;
    const tabButton = document.createElement("button");
    tabButton.type = "button";
    tabButton.setAttribute("role", "tab");
    tabButton.setAttribute("aria-selected", objectName === activePlaygroundTableName ? "true" : "false");
    const displayName = displayPlaygroundObjectName(objectName);
    tabButton.textContent = displayName;
    // VIEW は名前の横に VIEW と出す（色だけに頼らない）
    if (objectItem.objectKind === "view") {
      const kindLabel = document.createElement("span");
      kindLabel.className = "object-kind-label";
      kindLabel.textContent = " VIEW";
      tabButton.appendChild(kindLabel);
      tabButton.setAttribute("aria-label", displayName + "（VIEW）");
    }
    tabButton.addEventListener("click", () => {
      activePlaygroundTableName = objectName;
      renderPlaygroundTables();
    });
    tabBoxElement.appendChild(tabButton);
  });
  try {
    const preview = await readPlaygroundTablePreview(activePlaygroundTableName);
    let columnTypeMap = {};
    try {
      columnTypeMap = await readPlaygroundColumnTypeMap(activePlaygroundTableName);
    } catch (typeLookupError) {
      columnTypeMap = {};
    }
    let indexColumnMap = {};
    try {
      indexColumnMap = await readPlaygroundIndexColumnMap(activePlaygroundTableName);
    } catch (indexLookupError) {
      indexColumnMap = {};
    }
    const columnMetaList = preview.columnNameList.map((columnName, columnIndex) => {
      const sampleValue = preview.rowValueList.length ? preview.rowValueList[0][columnIndex] : null;
      const typeText = columnTypeMap[columnName] || columnTypeMap[String(columnName).toLowerCase()] || "";
      const isIndexed =
        !!indexColumnMap[columnName] || !!indexColumnMap[String(columnName).toLowerCase()];
      return {
        column_name: columnName,
        label_ja: "",
        value_kind: typeof sampleValue === "number" ? "num" : "txt",
        sql_type: typeText,
        is_indexed: isIndexed,
      };
    });
    // 列があるときだけ表を描く。無いときは案内文にする
    if (preview.columnNameList.length) {
      scrollElement.innerHTML = buildTableHtml(columnMetaList, preview.rowValueList);
    } else {
      scrollElement.innerHTML = '<p class="result-empty">列がありません。</p>';
    }
    let kindLabelText = "";
    playgroundObjectList.forEach((objectItem) => {
      // いま開いている対象が VIEW なら、フッタにも VIEW と書く
      if (objectItem.objectName === activePlaygroundTableName && objectItem.objectKind === "view") {
        kindLabelText = "VIEW ";
      }
    });
    footElement.textContent =
      kindLabelText +
      displayPlaygroundObjectName(activePlaygroundTableName) +
      " ・ 表示 " +
      preview.rowValueList.length +
      "行（最大50行）";
  } catch (previewError) {
    scrollElement.innerHTML =
      '<p class="result-empty">' + escapeHtml(String(previewError.message || previewError)) + "</p>";
    footElement.textContent = "";
  }
  renderKeywords();
}

/**
 * 練習用の世界の選択肢を select に並べる。
 *
 * 受け取る: なし
 * 返す: なし
 */
function fillPlaygroundWorldSelect() {
  const selectElement = getElement("playgroundWorldSelect");
  // 選択欄が無いときは描画しない
  if (!selectElement) {
    return;
  }
  while (selectElement.firstChild) {
    // 古い選択肢を消してから、いまの世界リストを並べる
    selectElement.removeChild(selectElement.firstChild);
  }
  playgroundWorldList.forEach((worldItem) => {
    // 各世界を選択肢の1行にする
    const optionElement = document.createElement("option");
    optionElement.value = worldItem.world_id;
    optionElement.textContent = worldItem.label_ja;
    selectElement.appendChild(optionElement);
  });
}

/**
 * 実験室用の世界 JSON を読む。
 *
 * 受け取る: なし
 * 返す: なし（async）
 */
async function loadPlaygroundWorldFile() {
  try {
    const response = await fetch("playground-worlds.json");
    // ファイルが無い・壊れているときは選択 UI を出さない
    if (!response.ok) {
      playgroundWorldList = [];
      return;
    }
    const worldFile = await response.json();
    playgroundWorldList = Array.isArray(worldFile.worlds) ? worldFile.worlds : [];
  } catch (worldLoadError) {
    playgroundWorldList = [];
  }
  fillPlaygroundWorldSelect();
}

/**
 * 選んだ世界の表を実験室へ入れる。
 *
 * 受け取る: なし
 * 返す: なし（async）
 */
async function loadSelectedPlaygroundWorld() {
  const selectElement = getElement("playgroundWorldSelect");
  const selectedWorldId = selectElement ? selectElement.value : "";
  let selectedWorld = null;
  playgroundWorldList.forEach((worldItem) => {
    // 選んだ world_id と一致する世界だけ採用する
    if (worldItem.world_id === selectedWorldId) {
      selectedWorld = worldItem;
    }
  });
  // 世界が選べていないときは入れない
  if (!selectedWorld || !selectedWorld.tables) {
    getElement("liveRegion").textContent = "入れる表の種類を選んでください。";
    return;
  }
  try {
    // 成功 → 左のテーブル情報を描き直す / 失敗 → 理由を読み上げる
    await loadPlaygroundWorldTables(selectedWorld.tables);
    lastRunSnapshot = null;
    renderResultEmpty();
    await renderPlaygroundTables();
    syncPlaygroundSafetyButtons();
    getElement("liveRegion").textContent = selectedWorld.label_ja + "の表を入れました。";
    switchOuterTab("table");
  } catch (loadWorldError) {
    getElement("liveRegion").textContent = String(loadWorldError.message || loadWorldError);
  }
}

/**
 * 実験室画面を開く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function showPlayground() {
  applyPlaygroundChrome(true);
  getElement("problemText").textContent = "SQL実験室";
  sqlInputElement().placeholder =
    "例: CREATE TABLE menus (id INTEGER, name TEXT, price INTEGER);";
  lastRunSnapshot = null;
  renderResultEmpty();
  renderKeywords();
  // 演習画面を出してから下書きを戻す。hidden のままだと色分けの重ね描きが空のまま残ることがある
  showExercise();
  restoreDraftIntoEditor();
  renderPlaygroundTables();
  renderExpected();
  sqlInputElement().focus();
}

/**
 * 判定結果の横に出す短い説明文を作る。
 *
 * 受け取る: judgeMode、resultRowCount、elapsedSec、isCorrect
 * 返す: 表示用の文字列
 */
function verdictMetaLabel(judgeMode, resultRowCount, elapsedSec, isCorrect) {
  const timeText = "実行時間 " + elapsedSec + "秒";
  // 表の中身で判定する問は、結果表の行数より「表の状態」を先に書く
  if (judgeMode === "table_state") {
    return isCorrect ? "表の中身が想定どおりです ・ " + timeText : timeText;
  }
  // 定義で判定する問は、CREATE / ALTER の結果として書く
  if (judgeMode === "catalog") {
    return isCorrect ? "定義が想定どおりです ・ " + timeText : timeText;
  }
  return resultRowCount + "行取得 ・ " + timeText;
}

/**
 * 今の問題を演習画面に描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderProblem() {
  const problemItem = currentProblem();
  const badgeElement = getElement("levelBadge");
  const chapterLabel = problemItem.chapter_number ? " ・ 第" + problemItem.chapter_number + "章" : "";
  badgeElement.textContent = problemItem.rank_name + " " + problemItem.question_no + chapterLabel;
  badgeElement.setAttribute("data-rank", problemItem.rank_name);
  badgeElement.hidden = false;
  getElement("problemText").textContent = problemItem.prompt_text;
  getElement("problemHint").textContent = problemItem.hint_text;
  const hintRowElement = getElement("hintRow");
  if (hintRowElement) {
    hintRowElement.hidden = true;
  }
  const hintToggle = getElement("hintToggle");
  hintToggle.setAttribute("aria-expanded", "false");
  hintToggle.textContent = "💡 ヒントを見る";
  activeTableName = Object.keys(problemTableMap(problemItem))[0];
  renderTableTabs();
  renderTable();
  renderKeywords();
  lastRunSnapshot = null;
  renderResultEmpty();
  switchOuterTab("table");
  renderExpected();
  hideSuggest();
  restoreDraftIntoEditor();
}

/**
 * 実験室の SQL を実行し、表一覧を更新する。表は消さない。
 *
 * 受け取る: bodyElement、sqlText
 * 返す: なし
 */
async function runPlaygroundUserSql(bodyElement, sqlText) {
  const startedAt = performance.now();
  let userResult;
  try {
    // 成功時: 最後の結果セットを表示する。CREATE だけのときは行なし
    userResult = await runPlaygroundSqlText(sqlText);
  } catch (runError) {
    lastRunSnapshot = { kind: "error", message: String(runError.message || runError) };
    bodyElement.innerHTML =
      '<div class="error-box"><p class="e-title">エラーが出ました。SQLを見直してください</p><code>' +
      escapeHtml(lastRunSnapshot.message) +
      "</code></div>";
    getElement("liveRegion").textContent = "エラーが出ました。" + lastRunSnapshot.message;
    await renderPlaygroundTables();
    syncPlaygroundSafetyButtons();
    return;
  }
  const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  lastRunSnapshot = {
    kind: "playground",
    columnNameList: userResult.columnNameList,
    rowValueList: userResult.rowValueList,
    elapsedSec,
  };
  rememberSqlHistory(sqlText);
  rememberWrittenPlaygroundNames(sqlText);
  const columnMetaList = userResult.columnNameList.map((columnName, columnIndex) => {
    const sampleValue = userResult.rowValueList.length ? userResult.rowValueList[0][columnIndex] : null;
    return {
      column_name: columnName,
      label_ja: "",
      value_kind: typeof sampleValue === "number" ? "num" : "txt",
    };
  });
  let resultHtml = '<div class="verdict">';
  resultHtml +=
    '<span class="badge-ok">実行しました</span><span class="result-meta">' +
    userResult.rowValueList.length +
    "行 ・ 実行時間 " +
    elapsedSec +
    "秒（表は残ります）</span>";
  resultHtml += "</div>";
  if (userResult.columnNameList.length) {
    resultHtml +=
      '<div class="table-scroll">' +
      buildTableHtml(columnMetaList, userResult.rowValueList) +
      "</div>";
  } else {
    resultHtml +=
      '<p class="result-empty">結果の行はありませんでした。CREATE / INSERT / UPDATE だけなら、左のテーブル情報を見てください。</p>';
  }
  resultHtml += '<div class="result-actions">';
  resultHtml += '<button type="button" class="btn-action" id="excelCopy">Excel用コピー</button>';
  resultHtml += "</div>";
  // トランザクション中は COMMIT / ROLLBACK を結果欄からも押せるようにする
  if (userResult.transactionOpen) {
    resultHtml +=
      '<p class="tx-note">トランザクション中です。COMMIT で確定、ROLLBACK で取り消せます。</p>';
    resultHtml += '<div class="result-actions">';
    resultHtml += '<button type="button" class="btn-action" id="playgroundCommitBtn">COMMIT</button>';
    resultHtml += '<button type="button" class="btn-action" id="playgroundRollbackBtn">ROLLBACK</button>';
    resultHtml += "</div>";
  }
  bodyElement.innerHTML = resultHtml;
  getElement("liveRegion").textContent =
    "実行しました。" + userResult.rowValueList.length + "行です。表は次の実行でも残ります。";
  const excelButton = getElement("excelCopy");
  // Excel コピーボタンがあるときだけイベントを付ける
  if (excelButton) {
    excelButton.addEventListener("click", () => {
      copyExcel(excelButton);
    });
  }
  const commitButton = getElement("playgroundCommitBtn");
  // トランザクション中の COMMIT ボタンがあるときだけ付ける
  if (commitButton) {
    commitButton.addEventListener("click", () => {
      runPlaygroundUserSql(bodyElement, "COMMIT;");
    });
  }
  const rollbackButton = getElement("playgroundRollbackBtn");
  // トランザクション中の ROLLBACK ボタンがあるときだけ付ける
  if (rollbackButton) {
    rollbackButton.addEventListener("click", () => {
      runPlaygroundUserSql(bodyElement, "ROLLBACK;");
    });
  }
  await renderPlaygroundTables();
  syncPlaygroundSafetyButtons();
}

/**
 * SQL を実行して結果を描く。
 *
 * 受け取る: なし
 * 返す: なし（async）
 */
async function runUserSql() {
  const bodyElement = getElement("resultBody");
  switchOuterTab("run");
  const sqlText = sqlInputElement().value.trim();
  if (!engineIsReady) {
    const status = getEngineStatus();
    const waitMessage = status.errorMessage
      ? "SQLの実行部品（PGlite）を読み込めませんでした。ページを開き直してください。"
      : "SQLの実行部品を読み込んでいます。少し待ってから、もう一度「実行」を押してください。";
    bodyElement.innerHTML =
      '<div class="error-box"><p class="e-title">実行できませんでした</p><code>' +
      escapeHtml(waitMessage) +
      "</code></div>";
    getElement("liveRegion").textContent = "実行できませんでした。" + waitMessage;
    return;
  }
  if (!sqlText) {
    bodyElement.innerHTML =
      '<div class="error-box"><p class="e-title">SQLが入力されていません</p><code>エディタにSQLを書いてから実行してください。</code></div>';
    getElement("liveRegion").textContent = "SQLが入力されていません。";
    return;
  }
  // 実験室は表を初期化せず、同じスキーマへ書き続ける
  if (isPlaygroundMode) {
    await runPlaygroundUserSql(bodyElement, sqlText);
    return;
  }
  const problemItem = currentProblem();
  const startedAt = performance.now();
  let userSnapshot;
  try {
    userSnapshot = await runProblemSqlWithSnapshots(problemTableMap(problemItem), sqlText);
  } catch (runError) {
    const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
    lastRunSnapshot = { kind: "error", message: String(runError.message || runError), elapsedSec };
    bodyElement.innerHTML =
      '<div class="error-box"><p class="e-title">エラーが出ました。SQLを見直してください</p><code>' +
      escapeHtml(lastRunSnapshot.message) +
      '</code></div><div class="result-actions"><button type="button" class="btn-action btn-ai" id="aiHintBtn">🤖 AIにヒントをもらう</button>' +
      (problemItem.judge_enabled
        ? '<button type="button" class="btn-action" id="toggleAnswer">解答例を見る</button>'
        : "") +
      "</div>" +
      answerBoxHtml();
    getElement("liveRegion").textContent = "エラーが出ました。" + lastRunSnapshot.message;
    bindAnswerToggle();
    bindAiHint();
    return;
  }
  const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  let isCorrect = false;
  if (problemItem.judge_enabled) {
    try {
      const modelSnapshot = await runProblemSqlWithSnapshots(
        problemTableMap(problemItem),
        problemItem.model_sql
      );
      isCorrect = judgeProblemRun(problemItem, userSnapshot, modelSnapshot);
    } catch (modelError) {
      isCorrect = false;
    }
  }
  const runKind = problemItem.judge_enabled ? (isCorrect ? "ok" : "wrong") : "sandbox";
  lastRunSnapshot = {
    kind: runKind,
    columnNameList: userSnapshot.columnNameList,
    rowValueList: userSnapshot.rowValueList,
    elapsedSec,
  };
  rememberSqlHistory(sqlText);
  if (isCorrect) {
    markProblemDone(problemItem.problem_id);
  }
  const columnMetaList = columnMetaFromResult(
    problemItem,
    userSnapshot.columnNameList,
    userSnapshot.rowValueList
  );
  const judgeMode = problemJudgeModeOf(problemItem);
  const resultRowCount = userSnapshot.rowValueList.length;
  const verdictMetaText = verdictMetaLabel(judgeMode, resultRowCount, elapsedSec, isCorrect);
  let resultHtml = '<div class="verdict">';
  if (!problemItem.judge_enabled) {
    resultHtml +=
      '<span class="badge-ok">実行しました</span><span class="result-meta">' +
      resultRowCount +
      "行 ・ 実行時間 " +
      elapsedSec +
      "秒（判定なし・表は次の実行で初期化されます）</span>";
  } else if (isCorrect) {
    resultHtml +=
      '<span class="badge-ok">正解！</span><span class="result-meta">' + verdictMetaText + "</span>";
  } else {
    resultHtml +=
      '<span class="badge-ng">想定結果と違います</span><button type="button" class="btn-action btn-ai" id="aiHintBtn">🤖 AIにヒントをもらう</button><span class="result-meta">' +
      verdictMetaText +
      "</span>";
  }
  resultHtml += "</div>";
  if (userSnapshot.columnNameList.length) {
    resultHtml +=
      '<div class="table-scroll">' +
      buildTableHtml(columnMetaList, userSnapshot.rowValueList) +
      "</div>";
  } else if (judgeMode === "table_state") {
    resultHtml += buildTableStateExpectedHtml(problemItem, userSnapshot.tableStateMap);
  } else if (judgeMode === "catalog") {
    resultHtml += buildCatalogExpectedHtml(userSnapshot.catalogSnapshot);
  } else {
    resultHtml += '<p class="result-empty">結果の行はありませんでした。</p>';
  }
  resultHtml += '<div class="result-actions">';
  resultHtml += '<button type="button" class="btn-action" id="excelCopy">Excel用コピー</button>';
  if (problemItem.judge_enabled) {
    resultHtml += '<button type="button" class="btn-action" id="toggleAnswer">解答例を見る</button>';
  }
  if (isCorrect && currentProblemIndex < problemList.length - 1) {
    resultHtml += '<button type="button" class="btn-action btn-next" id="nextProblem">次の問題へ</button>';
  }
  if (isCorrect && currentProblemIndex === problemList.length - 1) {
    resultHtml += '<button type="button" class="btn-action btn-next" id="backToTopBtn">問題一覧へ戻る</button>';
  }
  resultHtml += "</div>";
  resultHtml += answerBoxHtml();
  bodyElement.innerHTML = resultHtml;
  if (!problemItem.judge_enabled) {
    getElement("liveRegion").textContent =
      "実行しました。" + resultRowCount + "行です。表は次の実行で初期化されます。";
  } else {
    getElement("liveRegion").textContent = isCorrect
      ? "正解です。" + verdictMetaText
      : "想定結果と違います。もう一度見直してください。";
  }
  bindAnswerToggle();
  bindAiHint();
  const excelButton = getElement("excelCopy");
  if (excelButton) {
    excelButton.addEventListener("click", () => {
      copyExcel(excelButton);
    });
  }
  const nextButton = getElement("nextProblem");
  if (nextButton) {
    nextButton.addEventListener("click", () => {
      goToProblem(currentProblemIndex + 1);
    });
  }
  const backButton = getElement("backToTopBtn");
  if (backButton) {
    backButton.addEventListener("click", () => {
      showTop();
    });
  }
}

/**
 * 問題番号へ移動する。
 *
 * 受け取る: problemIndex
 * 返す: なし
 */
function goToProblem(problemIndex) {
  if (problemIndex < 0 || problemIndex >= problemList.length) {
    return;
  }
  applyPlaygroundChrome(false);
  currentProblemIndex = problemIndex;
  sqlInputElement().placeholder = "ここにSQLを書いてください";
  renderProblem();
  sqlInputElement().focus();
}

/**
 * トップ画面を出す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function showTop() {
  applyPlaygroundChrome(false);
  getElement("exerciseView").hidden = true;
  getElement("topView").hidden = false;
  window.scrollTo(0, 0);
  renderRankCards();
  renderTopProblemList();
}

/**
 * 演習画面を出す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function showExercise() {
  getElement("topView").hidden = true;
  getElement("exerciseView").hidden = false;
  window.scrollTo(0, 0);
}

/**
 * ランクカードを描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderRankCards() {
  const gridElement = getElement("rankGrid");
  gridElement.innerHTML = "";
  rankNameList.forEach((rankName) => {
    const rankProblems = problemList.filter((problemItem) => problemItem.rank_name === rankName);
    const doneCount = rankProblems.filter((problemItem) => isProblemDone(problemItem.problem_id)).length;
    const rankButton = document.createElement("button");
    rankButton.type = "button";
    rankButton.className = "rank-card";
    rankButton.setAttribute("data-rank", rankName);
    if (rankProblems.length === 0) {
      rankButton.disabled = true;
      rankButton.innerHTML =
        '<span class="rank-pill-card" data-rank="' +
        escapeHtml(rankName) +
        '">' +
        escapeHtml(rankName) +
        '</span><span class="rank-name">' +
        escapeHtml(rankName) +
        '</span><span class="rank-meta">準備中</span>';
    } else {
      rankButton.setAttribute("aria-pressed", rankName === selectedRankName ? "true" : "false");
      const percentDone = Math.round((doneCount / rankProblems.length) * 100);
      rankButton.innerHTML =
        '<span class="rank-pill-card" data-rank="' +
        escapeHtml(rankName) +
        '">' +
        escapeHtml(rankName) +
        '</span><span class="rank-name">' +
        escapeHtml(rankName) +
        '</span><span class="rank-meta">' +
        rankProblems.length +
        "問 ・ 解いた数 " +
        doneCount +
        '</span><span class="rank-bar" aria-hidden="true"><i style="width:' +
        percentDone +
        '%"></i></span>';
      rankButton.addEventListener("click", () => {
        selectedRankName = rankName;
        renderRankCards();
        renderTopProblemList();
      });
    }
    gridElement.appendChild(rankButton);
  });
}

/**
 * トップの問題リストを描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderTopProblemList() {
  getElement("topListRank").textContent = selectedRankName;
  const listElement = getElement("topProbList");
  listElement.innerHTML = "";
  problemList.forEach((problemItem, problemIndex) => {
    if (problemItem.rank_name !== selectedRankName) {
      return;
    }
    const listItem = document.createElement("li");
    const problemButton = document.createElement("button");
    problemButton.type = "button";
    const isDone = isProblemDone(problemItem.problem_id);
    const chapterLabel = problemItem.chapter_number ? "第" + problemItem.chapter_number + "章 ・ " : "";
    problemButton.innerHTML =
      '<span class="level-pill" data-rank="' +
      escapeHtml(problemItem.rank_name) +
      '">' +
      escapeHtml(problemItem.rank_name) +
      '</span><span class="q-badge">' +
      escapeHtml(problemItem.question_no) +
      '</span><span class="check-mark' +
      (isDone ? " done" : "") +
      '" aria-hidden="true">' +
      (isDone ? "✓" : "") +
      "</span><span><span class=\"p-title\">" +
      escapeHtml(problemItem.prompt_text) +
      '</span><span class="p-sub">' +
      chapterLabel +
      Object.keys(problemTableMap(problemItem)).join(" ＋ ") +
      (isDone ? " ・ 解けました" : "") +
      "</span></span>";
    problemButton.addEventListener("click", () => {
      showExercise();
      goToProblem(problemIndex);
    });
    listItem.appendChild(problemButton);
    listElement.appendChild(listItem);
  });
}

/**
 * 進捗ドロワーの開いているランクを初期化する。
 *
 * 受け取る: なし
 * 返す: なし
 */
function resetDrawerOpenRanks() {
  drawerOpenRankMap = {};
  const currentRankName = currentProblem().rank_name;
  rankNameList.forEach((rankName) => {
    drawerOpenRankMap[rankName] = rankName === currentRankName;
  });
}

/**
 * 進捗ドロワーの中身を描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderProgressList() {
  if (!drawerOpenRankMap) {
    resetDrawerOpenRanks();
  }
  const sectionBox = getElement("drawerSections");
  if (!sectionBox) {
    return;
  }
  sectionBox.innerHTML = "";
  rankNameList.forEach((rankName) => {
    const itemList = [];
    problemList.forEach((problemItem, problemIndex) => {
      if (problemItem.rank_name === rankName) {
        itemList.push({ problemItem, problemIndex });
      }
    });
    const totalCount = itemList.length;
    const doneCount = itemList.filter((item) => isProblemDone(item.problemItem.problem_id)).length;
    const sectionElement = document.createElement("div");
    sectionElement.className = "drawer-section";
    const isOpen = !!drawerOpenRankMap[rankName];
    const headButton = document.createElement("button");
    headButton.type = "button";
    headButton.className = "drawer-section-head";
    headButton.setAttribute("aria-expanded", isOpen ? "true" : "false");
    headButton.innerHTML =
      '<span class="rank-heading-badge" data-rank="' +
      escapeHtml(rankName) +
      '">' +
      escapeHtml(rankName) +
      '</span><span class="drawer-section-name">' +
      escapeHtml(rankName) +
      '</span><span class="drawer-count">' +
      doneCount +
      " / " +
      totalCount +
      '問</span><span class="drawer-arrow" aria-hidden="true">▼</span>';
    headButton.addEventListener("click", () => {
      drawerOpenRankMap[rankName] = !drawerOpenRankMap[rankName];
      renderProgressList();
    });
    sectionElement.appendChild(headButton);
    const bodyElement = document.createElement("div");
    bodyElement.className = "drawer-section-body";
    bodyElement.hidden = !isOpen;
    if (isOpen) {
      const visibleList = itemList.filter((item) => {
        return !(hideDoneProblems && isProblemDone(item.problemItem.problem_id));
      });
      if (totalCount === 0) {
        bodyElement.innerHTML = '<p class="drawer-empty">準備中です</p>';
      } else if (visibleList.length === 0) {
        bodyElement.innerHTML =
          '<p class="drawer-empty">' +
          (hideDoneProblems
            ? "解いた問題を隠しているため、表示する問題がありません（すべて解けています）"
            : "表示する問題がありません") +
          "</p>";
      } else {
        const listElement = document.createElement("ul");
        listElement.className = "prob-list";
        visibleList.forEach((item) => {
          const problemItem = item.problemItem;
          const problemIndex = item.problemIndex;
          const listItem = document.createElement("li");
          const itemButton = document.createElement("button");
          itemButton.type = "button";
          if (problemIndex === currentProblemIndex) {
            itemButton.className = "current";
          }
          const isDone = isProblemDone(problemItem.problem_id);
          itemButton.innerHTML =
            '<span class="check-mark' +
            (isDone ? " done" : "") +
            '" aria-hidden="true">' +
            (isDone ? "✓" : "") +
            "</span><span><span class=\"p-title\">" +
            escapeHtml(problemItem.question_no) +
            "：" +
            escapeHtml(problemItem.prompt_text) +
            '</span><span class="p-sub">' +
            Object.keys(problemTableMap(problemItem)).join(" ＋ ") +
            (problemIndex === currentProblemIndex ? " ・ 解いている問題" : "") +
            "</span></span>";
          itemButton.addEventListener("click", () => {
            getElement("progressDrawer").close();
            goToProblem(problemIndex);
          });
          listItem.appendChild(itemButton);
          listElement.appendChild(listItem);
        });
        bodyElement.appendChild(listElement);
      }
    }
    sectionElement.appendChild(bodyElement);
    sectionBox.appendChild(sectionElement);
  });
  const hideToggle = getElement("hideDoneToggle");
  if (hideToggle) {
    hideToggle.checked = hideDoneProblems;
    getElement("hideDoneState").textContent = hideDoneProblems ? "ON" : "OFF";
  }
}

/**
 * 予測変換の初期 ON/OFF を全スイッチへ反映する。
 *
 * 受け取る: isOn
 * 返す: なし
 */
function syncSuggestSetting(isOn) {
  document.querySelectorAll(".js-setting-suggest").forEach((toggleElement) => {
    toggleElement.checked = isOn;
  });
  document.querySelectorAll(".js-setting-suggest-state").forEach((stateElement) => {
    stateElement.textContent = isOn ? "ON" : "OFF";
  });
  getElement("suggestToggle").checked = isOn;
  getElement("suggestState").textContent = isOn ? "ON" : "OFF";
}

/**
 * アコーディオンに一番近い祖先を返す。
 *
 * 受け取る: startNode
 * 返す: 要素または null
 */
function closestAccordion(startNode) {
  let walkNode = startNode;
  while (walkNode && !(walkNode.classList && walkNode.classList.contains("acc"))) {
    walkNode = walkNode.parentElement;
  }
  return walkNode;
}

/**
 * トップのアコーディオンを演習フッターへ複製する。
 *
 * 受け取る: なし
 * 返す: なし
 */
function buildExerciseAccordion() {
  const mountElement = getElement("exerciseAccordionMount");
  const sourceElement = getElement("topAccordion");
  if (!mountElement || !sourceElement) {
    return;
  }
  const clonedAccordion = sourceElement.cloneNode(true);
  clonedAccordion.id = "exerciseAccordion";
  clonedAccordion.setAttribute("aria-label", "補足情報（演習画面）");
  const idMap = {};
  clonedAccordion.querySelectorAll("[id]").forEach((node) => {
    const oldId = node.id;
    const newId = oldId + "Ex";
    idMap[oldId] = newId;
    node.id = newId;
  });
  clonedAccordion.querySelectorAll("[aria-controls]").forEach((node) => {
    const oldRef = node.getAttribute("aria-controls");
    if (idMap[oldRef]) {
      node.setAttribute("aria-controls", idMap[oldRef]);
    }
  });
  clonedAccordion.querySelectorAll("[aria-labelledby]").forEach((node) => {
    const oldRef = node.getAttribute("aria-labelledby");
    if (idMap[oldRef]) {
      node.setAttribute("aria-labelledby", idMap[oldRef]);
    }
  });
  clonedAccordion.querySelectorAll(".acc-btn").forEach((node) => {
    node.setAttribute("aria-expanded", "false");
  });
  clonedAccordion.querySelectorAll(".acc-panel").forEach((node) => {
    node.hidden = true;
  });
  const resetConfirm = clonedAccordion.querySelector(".js-reset-confirm");
  if (resetConfirm) {
    resetConfirm.hidden = true;
  }
  mountElement.appendChild(clonedAccordion);
}

/**
 * 今の画面の下書き保存キーを返す。
 *
 * 受け取る: なし
 * 返す: 問題 id または "playground"
 */
function currentDraftStorageKey() {
  if (isPlaygroundMode) {
    return "playground";
  }
  const problemItem = currentProblem();
  if (!problemItem) {
    return "";
  }
  return problemItem.problem_id;
}

/**
 * 下書き全体を localStorage から読む。
 *
 * 受け取る: なし
 * 返す: オブジェクト
 */
function loadDraftMap() {
  try {
    const rawJson = localStorage.getItem(DRAFT_STORAGE_KEY) || "{}";
    const parsedMap = JSON.parse(rawJson);
    if (parsedMap && typeof parsedMap === "object" && !Array.isArray(parsedMap)) {
      return parsedMap;
    }
    return {};
  } catch (parseError) {
    return {};
  }
}

/**
 * 今の問題（または実験室）の SQL を下書き保存する。
 *
 * 受け取る: sqlText
 * 返す: なし
 */
function saveDraftForCurrent(sqlText) {
  const draftKey = currentDraftStorageKey();
  if (!draftKey) {
    return;
  }
  const draftMap = loadDraftMap();
  draftMap[draftKey] = sqlText;
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draftMap));
  } catch (saveError) {
    // 保存できなくても演習は続ける（プライベートモード等）
  }
}

/**
 * 今の問題の下書きを消す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function clearDraftForCurrent() {
  const draftKey = currentDraftStorageKey();
  if (!draftKey) {
    return;
  }
  const draftMap = loadDraftMap();
  delete draftMap[draftKey];
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draftMap));
  } catch (saveError) {
    // 保存できなくても演習は続ける
  }
}

/**
 * 入力の変化を少し待ってから下書き保存する。
 *
 * 受け取る: なし
 * 返す: なし
 */
function scheduleDraftSave() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
  }
  draftSaveTimer = setTimeout(() => {
    saveDraftForCurrent(sqlInputElement().value);
  }, 300);
}

/**
 * 保存してある下書きをエディタへ戻す。無ければ空にする。
 *
 * 受け取る: なし
 * 返す: なし
 * 処理の流れ:
 * 1. いまの問題／実験室のキーで下書きを読む
 * 2. textarea に文字を入れる（この代入は input イベントを出さない）
 * 3. 行番号と色分けを自分で揃える
 */
function restoreDraftIntoEditor() {
  const draftKey = currentDraftStorageKey();
  const draftMap = loadDraftMap();
  const savedText = draftKey && typeof draftMap[draftKey] === "string" ? draftMap[draftKey] : "";
  sqlInputElement().value = savedText;
  resetSqlUndoHistory();
  // 修正意図: value の代入だけでは input が飛ばない。色分けは input 待ちだと透明な文字だけになる
  syncLineNumbers();
  updateHighlight();
}

/**
 * 実行した SQL を履歴の先頭へ足す。
 *
 * 受け取る: sqlText
 * 返す: なし
 */
function rememberSqlHistory(sqlText) {
  const trimmedText = String(sqlText || "").trim();
  if (!trimmedText) {
    return;
  }
  // 直前と同じ文は重複して載せない
  if (sqlHistoryTextList[0] === trimmedText) {
    renderSqlHistoryOptions();
    return;
  }
  sqlHistoryTextList.unshift(trimmedText);
  if (sqlHistoryTextList.length > SQL_HISTORY_MAX) {
    sqlHistoryTextList = sqlHistoryTextList.slice(0, SQL_HISTORY_MAX);
  }
  renderSqlHistoryOptions();
}

/**
 * 履歴セレクトの選択肢を描き直す。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderSqlHistoryOptions() {
  const selectElement = getElement("sqlHistorySelect");
  if (!selectElement) {
    return;
  }
  selectElement.innerHTML = "";
  const placeholderOption = document.createElement("option");
  placeholderOption.value = "";
  placeholderOption.textContent = "入力履歴";
  selectElement.appendChild(placeholderOption);
  // 新しい実行から順に選択肢を足す
  sqlHistoryTextList.forEach((historyText, historyIndex) => {
    const optionElement = document.createElement("option");
    optionElement.value = String(historyIndex);
    const oneLine = historyText.replace(/\s+/g, " ").slice(0, 48);
    optionElement.textContent = oneLine + (historyText.length > 48 ? "…" : "");
    selectElement.appendChild(optionElement);
  });
}

/**
 * 履歴から選んだ SQL をエディタへ戻す。
 *
 * 受け取る: historyIndex
 * 返す: なし
 */
function restoreSqlFromHistory(historyIndex) {
  const historyText = sqlHistoryTextList[historyIndex];
  if (typeof historyText !== "string") {
    return;
  }
  const inputElement = sqlInputElement();
  writeSqlEditorText(inputElement, historyText, historyText.length, historyText.length);
  syncLineNumbers();
  updateHighlight();
  scheduleDraftSave();
  inputElement.focus();
}

/**
 * 選択行（無選択ならカーソル行）の -- コメントを付け外しする。
 *
 * 受け取る: inputElement
 * 返す: なし
 */
function toggleLineComment(inputElement) {
  const sqlText = inputElement.value;
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  const lineStart = sqlText.lastIndexOf("\n", startPos - 1) + 1;
  let lineEnd = sqlText.indexOf("\n", endPos);
  if (lineEnd === -1) {
    lineEnd = sqlText.length;
  }
  // 行の先頭だけ選んで次の行に入っていないときは、その行を含めない
  if (endPos > startPos && sqlText.charAt(endPos - 1) === "\n") {
    lineEnd = endPos - 1;
  }
  const blockText = sqlText.slice(lineStart, lineEnd);
  const lineList = blockText.split("\n");
  const nonemptyLineList = lineList.filter((lineText) => lineText.trim() !== "");
  const shouldUncomment =
    nonemptyLineList.length > 0 && nonemptyLineList.every((lineText) => /^\s*-- ?/.test(lineText));
  const newLineList = lineList.map((lineText) => {
    if (shouldUncomment) {
      return lineText.replace(/^(\s*)-- ?/, "$1");
    }
    if (lineText.trim() === "") {
      return lineText;
    }
    return lineText.replace(/^(\s*)/, "$1-- ");
  });
  const newBlockText = newLineList.join("\n");
  const nextText = sqlText.slice(0, lineStart) + newBlockText + sqlText.slice(lineEnd);
  writeSqlEditorText(inputElement, nextText, lineStart, lineStart + newBlockText.length);
  syncLineNumbers();
  scheduleDraftSave();
}

/**
 * 複数行選択を字下げ／字下げ戻しする。1 行の Tab はスペース 4 個を挿入する。
 *
 * 受け取る: inputElement、isOutdent
 * 返す: なし
 */
function indentSelectedLines(inputElement, isOutdent) {
  const sqlText = inputElement.value;
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  const selectedText = sqlText.slice(startPos, endPos);
  const hasMultiLine = selectedText.indexOf("\n") >= 0;
  // 1 行の Tab（字下げ戻しではない）は、カーソル位置へスペース 4 個
  if (!isOutdent && !hasMultiLine) {
    const nextText = sqlText.slice(0, startPos) + INDENT_SPACE_TEXT + sqlText.slice(endPos);
    const nextPos = startPos + INDENT_SPACE_TEXT.length;
    writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
    syncLineNumbers();
    scheduleDraftSave();
    return;
  }
  const lineStart = sqlText.lastIndexOf("\n", startPos - 1) + 1;
  let lineEnd = sqlText.indexOf("\n", endPos);
  if (lineEnd === -1) {
    lineEnd = sqlText.length;
  }
  if (endPos > startPos && sqlText.charAt(endPos - 1) === "\n") {
    lineEnd = endPos - 1;
  }
  const blockText = sqlText.slice(lineStart, lineEnd);
  const lineList = blockText.split("\n");
  const newLineList = lineList.map((lineText) => {
    if (isOutdent) {
      if (lineText.indexOf(INDENT_SPACE_TEXT) === 0) {
        return lineText.slice(INDENT_SPACE_TEXT.length);
      }
      if (lineText.charAt(0) === " " || lineText.charAt(0) === "\t") {
        return lineText.slice(1);
      }
      return lineText;
    }
    return INDENT_SPACE_TEXT + lineText;
  });
  const newBlockText = newLineList.join("\n");
  const nextText = sqlText.slice(0, lineStart) + newBlockText + sqlText.slice(lineEnd);
  writeSqlEditorText(inputElement, nextText, lineStart, lineStart + newBlockText.length);
  syncLineNumbers();
  scheduleDraftSave();
}

/**
 * 改行して、カーソルより左の行頭空白だけを次の行へコピーする。
 *
 * 受け取る: inputElement
 * 返す: なし
 * 処理の流れ:
 * 1. 行の先頭からカーソルまでの空白・タブだけを取る
 * 2. 選んでいる文字を、改行とその字下げで置き換える
 */
function insertNewlineKeepingIndent(inputElement) {
  const sqlText = inputElement.value;
  const startPos = inputElement.selectionStart;
  const endPos = inputElement.selectionEnd;
  const lineStart = sqlText.lastIndexOf("\n", startPos - 1) + 1;
  const textBeforeCursor = sqlText.slice(lineStart, startPos);
  const indentMatch = textBeforeCursor.match(/^[ \t]*/);
  const indentText = indentMatch ? indentMatch[0] : "";
  const insertText = "\n" + indentText;
  const nextText = sqlText.slice(0, startPos) + insertText + sqlText.slice(endPos);
  const nextPos = startPos + insertText.length;
  writeSqlEditorText(inputElement, nextText, nextPos, nextPos);
  syncLineNumbers();
  updateHighlight();
  scheduleDraftSave();
}

/**
 * 整形用に SQL を語句へ分ける。
 *
 * 受け取る: sqlText
 * 返す: { kind, text } の配列。kind は word / space / string / comment / punct
 */
function tokenizeSqlForFormat(sqlText) {
  const tokenList = [];
  let charIndex = 0;
  const textLength = sqlText.length;
  while (charIndex < textLength) {
    const currentChar = sqlText.charAt(charIndex);
    const nextChar = charIndex + 1 < textLength ? sqlText.charAt(charIndex + 1) : "";
    if (currentChar === "'") {
      let quoteEnd = charIndex + 1;
      while (quoteEnd < textLength) {
        if (sqlText.charAt(quoteEnd) === "'") {
          if (sqlText.charAt(quoteEnd + 1) === "'") {
            quoteEnd += 2;
            continue;
          }
          quoteEnd += 1;
          break;
        }
        quoteEnd += 1;
      }
      tokenList.push({ kind: "string", text: sqlText.slice(charIndex, quoteEnd) });
      charIndex = quoteEnd;
      continue;
    }
    if (currentChar === '"') {
      let dquoteEnd = charIndex + 1;
      while (dquoteEnd < textLength && sqlText.charAt(dquoteEnd) !== '"') {
        dquoteEnd += 1;
      }
      if (dquoteEnd < textLength) {
        dquoteEnd += 1;
      }
      tokenList.push({ kind: "string", text: sqlText.slice(charIndex, dquoteEnd) });
      charIndex = dquoteEnd;
      continue;
    }
    if (currentChar === "-" && nextChar === "-") {
      let lineEnd = sqlText.indexOf("\n", charIndex);
      if (lineEnd === -1) {
        lineEnd = textLength;
      }
      tokenList.push({ kind: "comment", text: sqlText.slice(charIndex, lineEnd) });
      charIndex = lineEnd;
      continue;
    }
    if (currentChar === "/" && nextChar === "*") {
      let blockEnd = sqlText.indexOf("*/", charIndex + 2);
      if (blockEnd === -1) {
        blockEnd = textLength;
      } else {
        blockEnd += 2;
      }
      tokenList.push({ kind: "comment", text: sqlText.slice(charIndex, blockEnd) });
      charIndex = blockEnd;
      continue;
    }
    if (/\s/.test(currentChar)) {
      let spaceEnd = charIndex + 1;
      while (spaceEnd < textLength && /\s/.test(sqlText.charAt(spaceEnd))) {
        spaceEnd += 1;
      }
      tokenList.push({ kind: "space", text: sqlText.slice(charIndex, spaceEnd) });
      charIndex = spaceEnd;
      continue;
    }
    if (/[A-Za-z_]/.test(currentChar)) {
      let wordEnd = charIndex + 1;
      while (wordEnd < textLength && isSqlWordChar(sqlText.charAt(wordEnd))) {
        wordEnd += 1;
      }
      tokenList.push({ kind: "word", text: sqlText.slice(charIndex, wordEnd) });
      charIndex = wordEnd;
      continue;
    }
    tokenList.push({ kind: "punct", text: currentChar });
    charIndex += 1;
  }
  return tokenList;
}

/**
 * sql-formatter で PostgreSQL 向けに読みやすくそろえた SQL を返す。
 *
 * 受け取る: sqlText
 * 返す: 整形した文字列。空、またはライブラリが無いときは入力のまま
 *
 * 処理の流れ:
 * 1. 前後の空白だけなら入力を返す
 * 2. 画面に読み込んだ sql-formatter の format に渡す
 * 3. 末尾の改行の有無を入力に合わせる
 */
function formatSqlText(sqlText) {
  const sourceText = String(sqlText ?? "");
  // 空白だけのときは、ライブラリに渡さずそのまま返す
  if (!sourceText.trim()) {
    return sourceText;
  }
  const formatterApi = globalThis.sqlFormatter;
  // 読み込みに失敗しているときは入力を消さない
  if (!formatterApi || typeof formatterApi.format !== "function") {
    return sourceText;
  }
  const formattedText = formatterApi.format(sourceText.trim(), SQL_FORMATTER_OPTION_MAP);
  return formattedText.replace(/[ \t]+\n/g, "\n").trimEnd() + (sourceText.endsWith("\n") ? "\n" : "");
}

/**
 * エディタの SQL を整形する。失敗しても入力は消さない。
 *
 * 受け取る: なし
 * 返す: なし
 */
function formatEditorSql() {
  const inputElement = sqlInputElement();
  try {
    const formattedText = formatSqlText(inputElement.value);
    writeSqlEditorText(inputElement, formattedText, formattedText.length, formattedText.length);
    syncLineNumbers();
    updateHighlight();
    scheduleDraftSave();
  } catch (formatError) {
    // 整形に失敗したときは入力を触らない
    syncLineNumbers();
  }
}

/**
 * 画面のボタン・入力にイベントを付ける。
 *
 * 受け取る: なし
 * 返す: なし
 */
function bindUiEvents() {
  getElement("hintToggle").addEventListener("click", function onHintToggle() {
    const hintRowElement = getElement("hintRow");
    const willOpen = hintRowElement.hidden;
    hintRowElement.hidden = !willOpen;
    this.setAttribute("aria-expanded", willOpen ? "true" : "false");
    this.textContent = willOpen ? "💡 ヒントを閉じる" : "💡 ヒントを見る";
  });
  getElement("siteNameBtn").addEventListener("click", () => {
    showTop();
  });
  getElement("backToTop").addEventListener("click", showTop);
  getElement("openPlaygroundBtn").addEventListener("click", () => {
    showPlayground();
  });
  getElement("undoPlaygroundBtn").addEventListener("click", async () => {
    const willRestore = window.confirm("最後に実行する前の表に戻します。いまの変更は消えます。");
    // やめるを押したときは何もしない
    if (!willRestore) {
      return;
    }
    try {
      await restorePlaygroundLastRun();
      lastRunSnapshot = null;
      renderResultEmpty();
      await renderPlaygroundTables();
      syncPlaygroundSafetyButtons();
      getElement("liveRegion").textContent = "直前の実行の前の表に戻しました。";
      switchOuterTab("table");
    } catch (restoreError) {
      getElement("liveRegion").textContent = String(restoreError.message || restoreError);
    }
  });
  getElement("loadPlaygroundWorldBtn").addEventListener("click", () => {
    loadSelectedPlaygroundWorld();
  });
  getElement("resetPlaygroundBtn").addEventListener("click", async () => {
    const willClear = window.confirm("実験室の表を全部消します。元に戻せません。");
    // やめるを押したときは何もしない
    if (!willClear) {
      return;
    }
    try {
      await resetPlaygroundSchema();
      playgroundWrittenNameMap = {};
      lastRunSnapshot = null;
      renderResultEmpty();
      await renderPlaygroundTables();
      syncPlaygroundSafetyButtons();
      getElement("liveRegion").textContent = "実験室の表を全部消しました。";
    } catch (resetError) {
      getElement("liveRegion").textContent = String(resetError.message || resetError);
    }
  });
  getElement("outerTabTable").addEventListener("click", () => {
    switchOuterTab("table");
  });
  getElement("outerTabRun").addEventListener("click", () => {
    switchOuterTab("run");
  });
  getElement("outerTabExpected").addEventListener("click", () => {
    switchOuterTab("expected");
  });
  getElement("runBtn").addEventListener("click", () => {
    runUserSql();
  });
  getElement("resetSql").addEventListener("click", () => {
    const inputElement = sqlInputElement();
    writeSqlEditorText(inputElement, "", 0, 0);
    lastRunSnapshot = null;
    clearDraftForCurrent();
    syncLineNumbers();
    hideSuggest();
    renderResultEmpty();
    switchOuterTab("run");
    sqlInputElement().focus();
  });
  getElement("formatSqlBtn").addEventListener("click", () => {
    formatEditorSql();
    sqlInputElement().focus();
  });
  renderSqlHistoryOptions();
  getElement("sqlHistorySelect").addEventListener("change", function onHistoryChange() {
    const historyIndex = Number(this.value);
    // プレースホルダ（空）を選んだときは何もしない
    if (this.value === "" || Number.isNaN(historyIndex)) {
      return;
    }
    restoreSqlFromHistory(historyIndex);
    this.value = "";
  });
  getElement("aiOutput").addEventListener("click", function onAiOutput() {
    copyAiPrompt(this);
  });
  const inputElement = sqlInputElement();
  inputElement.addEventListener("beforeinput", (inputEvent) => {
    // 変換中の IME は compositionstart で記録する
    if (isApplyingSqlUndo || inputEvent.isComposing) {
      return;
    }
    recordSqlUndoSnapshot(inputElement, true);
  });
  inputElement.addEventListener("compositionstart", () => {
    recordSqlUndoSnapshot(inputElement, false);
  });
  inputElement.addEventListener("input", () => {
    syncLineNumbers();
    updateSuggest();
    scheduleDraftSave();
  });
  inputElement.addEventListener("scroll", () => {
    lineNumsElement().scrollTop = inputElement.scrollTop;
    const highlightElement = sqlHighlightElement();
    if (highlightElement) {
      highlightElement.scrollTop = inputElement.scrollTop;
      highlightElement.scrollLeft = inputElement.scrollLeft;
    }
    if (isSuggestVisible()) {
      positionSuggest();
    }
  });
  inputElement.addEventListener("keydown", (keyEvent) => {
    // 範囲を選んだ状態の ' や " は、選んだ文字をその引用符で囲む
    if (
      (keyEvent.key === "'" || keyEvent.key === '"') &&
      !keyEvent.ctrlKey &&
      !keyEvent.metaKey &&
      !keyEvent.altKey
    ) {
      // 実際に範囲があるときだけ囲み、無いときは普通に ' や " を入力する
      if (inputElement.selectionStart !== inputElement.selectionEnd) {
        keyEvent.preventDefault();
        wrapSelectionWithQuote(inputElement, keyEvent.key);
        return;
      }
    }
    // ( の対閉じ、空の () の Backspace、次が ) のときの重ね打ち防止
    if (tryApplyRoundParenKey(inputElement, keyEvent)) {
      return;
    }
    // Ctrl+Enter / Command+Enter は予測変換中でも実行する
    if ((keyEvent.ctrlKey || keyEvent.metaKey) && keyEvent.key === "Enter") {
      keyEvent.preventDefault();
      runUserSql();
      return;
    }
    // Ctrl+/ は選んだ行のコメントを付け外しする
    if ((keyEvent.ctrlKey || keyEvent.metaKey) && keyEvent.key === "/") {
      keyEvent.preventDefault();
      toggleLineComment(inputElement);
      return;
    }
    // Ctrl+Z で元に戻す。Ctrl+Y と Ctrl+Shift+Z でやり直す
    if ((keyEvent.ctrlKey || keyEvent.metaKey) && !keyEvent.altKey) {
      const keyLower = String(keyEvent.key || "").toLowerCase();
      if (keyLower === "z" && keyEvent.shiftKey) {
        keyEvent.preventDefault();
        redoSqlEditor(inputElement);
        return;
      }
      if (keyLower === "z") {
        keyEvent.preventDefault();
        undoSqlEditor(inputElement);
        return;
      }
      if (keyLower === "y") {
        keyEvent.preventDefault();
        redoSqlEditor(inputElement);
        return;
      }
    }
    // 予測変換が出ている間は、矢印・Tab・Escape を候補操作用にする。Enter は改行
    if (isSuggestVisible()) {
      if (keyEvent.key === "ArrowDown") {
        keyEvent.preventDefault();
        setSuggestIndex(suggestActiveIndex + 1);
        return;
      }
      if (keyEvent.key === "ArrowUp") {
        keyEvent.preventDefault();
        setSuggestIndex(suggestActiveIndex - 1);
        return;
      }
      if (keyEvent.key === "Tab") {
        keyEvent.preventDefault();
        const chosen = suggestCandidateList[suggestActiveIndex] || suggestCandidateList[0];
        if (chosen) {
          completeTypedWord(chosen);
        }
        return;
      }
      if (keyEvent.key === "Enter") {
        keyEvent.preventDefault();
        hideSuggest();
        insertNewlineKeepingIndent(inputElement);
        return;
      }
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        hideSuggest();
        return;
      }
    } else if (keyEvent.key === "Tab") {
      keyEvent.preventDefault();
      indentSelectedLines(inputElement, keyEvent.shiftKey);
      return;
    } else if (keyEvent.key === "Enter") {
      // 予測変換が無いときの Enter も、前の行の字下げを引き継ぐ
      keyEvent.preventDefault();
      insertNewlineKeepingIndent(inputElement);
    }
  });
  inputElement.addEventListener("click", () => {
    updateSuggest();
    updateHighlight();
  });
  inputElement.addEventListener("keyup", (keyEvent) => {
    // 修正意図: 予測変換中の ↑↓ は keydown で候補を動かす。keyup で作り直すと選択が先頭に戻る
    if (isSuggestVisible() && (keyEvent.key === "ArrowUp" || keyEvent.key === "ArrowDown")) {
      return;
    }
    if (
      keyEvent.key === "ArrowLeft" ||
      keyEvent.key === "ArrowRight" ||
      keyEvent.key === "Home" ||
      keyEvent.key === "End" ||
      keyEvent.key === "ArrowUp" ||
      keyEvent.key === "ArrowDown"
    ) {
      updateSuggest();
      updateHighlight();
    }
  });
  document.addEventListener("mousedown", (mouseEvent) => {
    const boxElement = getElement("suggestBox");
    if (isSuggestVisible() && !boxElement.contains(mouseEvent.target) && mouseEvent.target !== inputElement) {
      hideSuggest();
    }
  });
  const kwToggle = getElement("kwToggle");
  const kwBody = getElement("kwBody");
  const kwPanel = getElement("keywordPanel");
  let savedKw = null;
  try {
    savedKw = localStorage.getItem(KEYWORD_VISIBLE_KEY);
  } catch (storageError) {
    savedKw = null;
  }
  const keywordVisible = savedKw !== "0";
  kwToggle.checked = keywordVisible;
  function applyKeywordVisibility() {
    const isOn = kwToggle.checked;
    kwBody.hidden = !isOn;
    kwPanel.classList.toggle("kw-hidden", !isOn);
    getElement("kwState").textContent = isOn ? "ON" : "OFF";
    try {
      localStorage.setItem(KEYWORD_VISIBLE_KEY, isOn ? "1" : "0");
    } catch (storageError) {
      // 保存失敗は無視する
    }
  }
  kwToggle.addEventListener("change", applyKeywordVisibility);
  applyKeywordVisibility();
  getElement("suggestToggle").addEventListener("change", function onSuggestToggle() {
    getElement("suggestState").textContent = this.checked ? "ON" : "OFF";
    if (!this.checked) {
      hideSuggest();
    } else {
      updateSuggest();
    }
  });
  const drawerElement = getElement("progressDrawer");
  getElement("openProgress").addEventListener("click", function onOpenProgress() {
    lastFocusedElement = this;
    resetDrawerOpenRanks();
    renderProgressList();
    drawerElement.showModal();
    getElement("closeProgress").focus();
  });
  getElement("closeProgress").addEventListener("click", () => {
    drawerElement.close();
  });
  drawerElement.addEventListener("click", (mouseEvent) => {
    const drawerRect = drawerElement.getBoundingClientRect();
    if (
      mouseEvent.clientX < drawerRect.left ||
      mouseEvent.clientX > drawerRect.right ||
      mouseEvent.clientY < drawerRect.top ||
      mouseEvent.clientY > drawerRect.bottom
    ) {
      drawerElement.close();
    }
  });
  drawerElement.addEventListener("close", () => {
    if (lastFocusedElement) {
      lastFocusedElement.focus();
    }
  });
  getElement("resetProgress").addEventListener("click", () => {
    doneProblemIdList = [];
    saveDoneProblemIdList(doneProblemIdList);
    renderProgressList();
  });
  const hideToggle = getElement("hideDoneToggle");
  hideToggle.checked = hideDoneProblems;
  getElement("hideDoneState").textContent = hideDoneProblems ? "ON" : "OFF";
  hideToggle.addEventListener("change", () => {
    hideDoneProblems = hideToggle.checked;
    getElement("hideDoneState").textContent = hideDoneProblems ? "ON" : "OFF";
    try {
      localStorage.setItem(HIDE_DONE_KEY, hideDoneProblems ? "1" : "0");
    } catch (storageError) {
      // 保存失敗は無視する
    }
    renderProgressList();
  });
  buildExerciseAccordion();
  document.querySelectorAll(".acc-btn").forEach((accordionButton) => {
    accordionButton.addEventListener("click", () => {
      const panelElement = getElement(accordionButton.getAttribute("aria-controls"));
      const willOpen = panelElement.hidden;
      panelElement.hidden = !willOpen;
      accordionButton.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });
  });
  let savedSuggest = null;
  try {
    savedSuggest = localStorage.getItem(SUGGEST_DEFAULT_KEY);
  } catch (storageError) {
    savedSuggest = null;
  }
  syncSuggestSetting(savedSuggest !== "0");
  document.querySelectorAll(".js-setting-suggest").forEach((settingToggle) => {
    settingToggle.addEventListener("change", () => {
      const isOn = settingToggle.checked;
      try {
        localStorage.setItem(SUGGEST_DEFAULT_KEY, isOn ? "1" : "0");
      } catch (storageError) {
        // 保存失敗は無視する
      }
      syncSuggestSetting(isOn);
      if (!isOn) {
        hideSuggest();
      }
    });
  });
  document.querySelectorAll(".js-reset-all-btn").forEach((resetButton) => {
    resetButton.addEventListener("click", () => {
      const accordionRoot = closestAccordion(resetButton);
      if (!accordionRoot) {
        return;
      }
      const doneMessage = accordionRoot.querySelector(".js-reset-done");
      if (doneMessage) {
        doneMessage.textContent = "";
      }
      const confirmBox = accordionRoot.querySelector(".js-reset-confirm");
      if (confirmBox) {
        confirmBox.hidden = false;
        const confirmButton = confirmBox.querySelector(".js-reset-confirm-btn");
        if (confirmButton) {
          confirmButton.focus();
        }
      }
    });
  });
  document.querySelectorAll(".js-reset-cancel-btn").forEach((cancelButton) => {
    cancelButton.addEventListener("click", () => {
      const accordionRoot = closestAccordion(cancelButton);
      if (!accordionRoot) {
        return;
      }
      const confirmBox = accordionRoot.querySelector(".js-reset-confirm");
      if (confirmBox) {
        confirmBox.hidden = true;
      }
      const originButton = accordionRoot.querySelector(".js-reset-all-btn");
      if (originButton) {
        originButton.focus();
      }
    });
  });
  document.querySelectorAll(".js-reset-confirm-btn").forEach((confirmButton) => {
    confirmButton.addEventListener("click", () => {
      doneProblemIdList = [];
      saveDoneProblemIdList(doneProblemIdList);
      document.querySelectorAll(".js-reset-confirm").forEach((confirmBox) => {
        confirmBox.hidden = true;
      });
      document.querySelectorAll(".js-reset-done").forEach((doneMessage) => {
        doneMessage.textContent = "進捗をすべて消しました。";
      });
      renderRankCards();
      renderTopProblemList();
    });
  });
}

/**
 * 問題 JSON を読み、画面を初期化する。
 *
 * 受け取る: なし
 * 返す: なし
 */
async function startApp() {
  const response = await fetch("problems.json");
  if (!response.ok) {
    getElement("topView").innerHTML =
      '<p class="result-empty">問題データを読み込めませんでした。HTTP サーバ経由で開いてください。</p>';
    return;
  }
  const problemFile = await response.json();
  problemList = problemFile.problems || [];
  if (Array.isArray(problemFile.rank_order) && problemFile.rank_order.length) {
    rankNameList = problemFile.rank_order;
  }
  await loadPlaygroundWorldFile();
  bindUiEvents();
  syncLineNumbers();
  renderProblem();
  renderRankCards();
  renderTopProblemList();
  try {
    await startSqlEngine();
    engineIsReady = true;
    renderExpected();
  } catch (engineError) {
    engineIsReady = false;
    renderExpected();
  }
}

startApp();
