/**
 * 個人用 SQL 学習サイトの画面操作。
 *
 * 含まれるもの:
 * - トップ画面（ランク・問題一覧）と演習画面（表・エディタ・実行）
 * - SQL実験室（問題なし。CREATE TABLE した表は次の実行でも残る）
 * - problems.json の読み込みと進捗（localStorage）
 * - PGlite エンジンへの実行依頼と正解判定の表示
 *
 * 処理の流れ:
 * 1. 問題 JSON を読み、エンジンを起動する
 * 2. トップでランクと問題を選ぶか、実験室を開く
 * 3. 演習は実行のたび表を初期化する。実験室は表を残す
 */

import {
  startSqlEngine,
  getEngineStatus,
  runSqlOnFreshTables,
  resultsMatch,
  runPlaygroundSqlText,
  listPlaygroundTableNameList,
  readPlaygroundTablePreview,
  resetPlaygroundSchema,
} from "./sql-engine.js";

const PLAYGROUND_KEYWORD_ON = [
  "CREATE TABLE",
  "DROP TABLE",
  "ALTER TABLE",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "SELECT",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "ORDER BY",
  "GROUP BY",
  "JOIN",
  "ON",
  "IS NULL",
  "NOT NULL",
  "INTEGER",
  "TEXT",
  "PRIMARY KEY",
  "OFFSET",
  "FETCH",
  "NEXT",
  "ROWS",
  "ONLY",
];
const PLAYGROUND_OPERATOR_ON = ["=", "<>", ">=", "<=", ">", "<", "+", "-"];

const PROGRESS_STORAGE_KEY = "sql-learning-progress-v1";
const KEYWORD_VISIBLE_KEY = "sql-learning-kw-visible-v1";
const SUGGEST_DEFAULT_KEY = "sql-learning-suggest-default-v1";
const HIDE_DONE_KEY = "sql-learning-hide-done-v1";

let problemList = [];
let rankNameList = ["初級", "中級", "上級", "超級"];
let currentProblemIndex = 0;
let activeTableName = null;
let isPlaygroundMode = false;
let playgroundTableNameList = [];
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
 * 表名と列名の候補語を集める。
 *
 * 受け取る: problemItem
 * 返す: 文字列の配列
 */
/**
 * 今の画面で使うキーワードと列名候補を返す。
 *
 * 受け取る: なし
 * 返す: { keyword_on, keyword_off, operator_on, operator_off, columnWordList }
 */
function getKeywordBundle() {
  // 実験室は問題 JSON を使わず、DDL 用の固定語と作った表名を候補にする
  if (isPlaygroundMode) {
    return {
      keyword_on: PLAYGROUND_KEYWORD_ON,
      keyword_off: [],
      operator_on: PLAYGROUND_OPERATOR_ON,
      operator_off: [],
      columnWordList: playgroundTableNameList.slice(),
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

function collectColumnWords(problemItem) {
  const wordList = [];
  const tableNameList = Object.keys(problemItem.tables);
  // 各表について、表名と列名を候補へ足す
  tableNameList.forEach((tableName) => {
    wordList.push(tableName);
    problemItem.tables[tableName].columns.forEach((column) => {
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
 * コメントだけ色を付けた SQL 表示用 HTML を作る。利用者 SQL は必ずエスケープする。
 *
 * 受け取る: sqlText
 * 返す: HTML 文字列
 */
function buildHighlightHtml(sqlText) {
  const text = sqlText;
  let outHtml = "";
  let charIndex = 0;
  const textLength = text.length;
  while (charIndex < textLength) {
    const currentChar = text.charAt(charIndex);
    const nextChar = charIndex + 1 < textLength ? text.charAt(charIndex + 1) : "";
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
      outHtml += escapeHtml(text.slice(charIndex, quoteEnd));
      charIndex = quoteEnd;
      continue;
    }
    if (currentChar === '"') {
      let dquoteEnd = charIndex + 1;
      while (dquoteEnd < textLength && text.charAt(dquoteEnd) !== '"') {
        dquoteEnd += 1;
      }
      if (dquoteEnd < textLength) {
        dquoteEnd += 1;
      }
      outHtml += escapeHtml(text.slice(charIndex, dquoteEnd));
      charIndex = dquoteEnd;
      continue;
    }
    if (currentChar === "-" && nextChar === "-") {
      let lineEnd = text.indexOf("\n", charIndex);
      if (lineEnd === -1) {
        lineEnd = textLength;
      }
      outHtml += '<span class="sql-comment">' + escapeHtml(text.slice(charIndex, lineEnd)) + "</span>";
      charIndex = lineEnd;
      continue;
    }
    if (currentChar === "/" && nextChar === "*") {
      let blockEnd = text.indexOf("*/", charIndex + 2);
      if (blockEnd === -1) {
        blockEnd = textLength;
      } else {
        blockEnd += 2;
      }
      outHtml += '<span class="sql-comment">' + escapeHtml(text.slice(charIndex, blockEnd)) + "</span>";
      charIndex = blockEnd;
      continue;
    }
    outHtml += escapeHtml(currentChar);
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
  highlightElement.innerHTML = buildHighlightHtml(sqlInputElement().value);
  highlightElement.scrollTop = sqlInputElement().scrollTop;
  highlightElement.scrollLeft = sqlInputElement().scrollLeft;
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
 * セル表示用 HTML。null は「空」と出す。値はエスケープする。
 *
 * 受け取る: cellValue
 * 返す: HTML 断片
 */
function cellHtml(cellValue) {
  if (cellValue === null || cellValue === undefined) {
    return '<span class="null-cell" aria-label="空の値">-</span>';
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
    tableHtml +=
      '<th scope="col" class="' +
      numClass +
      '">' +
      escapeHtml(columnMeta.column_name) +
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
  const tableNameList = Object.keys(problemItem.tables);
  const tabBoxElement = getElement("tableTabs");
  tabBoxElement.innerHTML = "";
  tableNameList.forEach((tableName) => {
    const tabButton = document.createElement("button");
    tabButton.type = "button";
    tabButton.setAttribute("role", "tab");
    tabButton.setAttribute("aria-selected", tableName === activeTableName ? "true" : "false");
    const labelJa = problemItem.tables[tableName].label_ja;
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
 * 今の表の中身を描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderTable() {
  const problemItem = currentProblem();
  const tableDef = problemItem.tables[activeTableName];
  getElement("tableScroll").innerHTML = buildTableHtml(tableDef.columns, tableDef.rows);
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
 * キーワード帯を今の問題に合わせて描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function renderKeywords() {
  const keywordBundle = getKeywordBundle();
  const reservedBox = getElement("kwReserved");
  reservedBox.innerHTML = "";
  keywordBundle.keyword_on.forEach((word) => {
    reservedBox.appendChild(createKeywordChip(word, false, "kw"));
  });
  keywordBundle.keyword_off.forEach((word) => {
    reservedBox.appendChild(createKeywordChip(word, true, "kw"));
  });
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
  inputElement.value = currentValue.slice(0, startPos) + insertText + currentValue.slice(endPos);
  const nextPos = startPos + insertText.length;
  inputElement.focus();
  inputElement.setSelectionRange(nextPos, nextPos);
  syncLineNumbers();
  updateSuggest();
}

/**
 * 単語をカーソル位置へ入れる。前後に空白を足す。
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
  let addText = word;
  if (beforeText && !/\s$/.test(beforeText)) {
    addText = " " + addText;
  }
  if (!afterText || !/^\s/.test(afterText)) {
    addText = addText + " ";
  }
  inputElement.value = beforeText + addText + afterText;
  const nextPos = (beforeText + addText).length;
  inputElement.focus();
  inputElement.setSelectionRange(nextPos, nextPos);
  syncLineNumbers();
  updateSuggest();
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
 * 候補語で今の単語を置き換える。
 *
 * 受け取る: candidateWord
 * 返す: なし
 */
function completeTypedWord(candidateWord) {
  const inputElement = sqlInputElement();
  const cursorPos = inputElement.selectionStart || 0;
  const typedWord = currentTypedWord();
  const replaceStart = cursorPos - typedWord.length;
  const currentValue = inputElement.value;
  const afterText = currentValue.slice(cursorPos);
  const keywordBundle = getKeywordBundle();
  let suffixText = "";
  if (!/^\s/.test(afterText) && !/^[),;]/.test(afterText)) {
    suffixText = " ";
  } else if (keywordBundle.keyword_on.indexOf(candidateWord) >= 0 && afterText === "") {
    suffixText = " ";
  }
  const addText = candidateWord + suffixText;
  inputElement.value = currentValue.slice(0, replaceStart) + addText + afterText;
  const nextPos = replaceStart + addText.length;
  inputElement.focus();
  inputElement.setSelectionRange(nextPos, nextPos);
  syncLineNumbers();
  hideSuggest();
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
  Object.keys(problemItem.tables).forEach((tableName) => {
    problemItem.tables[tableName].columns.forEach((column) => {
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
  runSqlOnFreshTables(problemItem.tables, problemItem.model_sql)
    .then((modelResult) => {
      const columnMetaList = columnMetaFromResult(
        problemItem,
        modelResult.columnNameList,
        modelResult.rowValueList
      );
      let expectedHtml = '<p class="result-meta" style="margin:0 0 10px">' + modelResult.rowValueList.length + "行</p>";
      if (modelResult.columnNameList.length) {
        expectedHtml += buildTableHtml(columnMetaList, modelResult.rowValueList);
      } else {
        expectedHtml += '<p class="result-empty">結果の行はありませんでした。</p>';
      }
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
 * AI に貼る用の文を組み立ててコピーする。
 *
 * 受け取る: buttonElement
 * 返す: なし
 */
function copyAiPrompt(buttonElement) {
  const partList = [];
  if (isPlaygroundMode) {
    partList.push("ブラウザの PostgreSQL（PGlite）で SQL を自由に書いています。ヒントをください。");
    partList.push("");
    partList.push("いまある表: " + (playgroundTableNameList.join(", ") || "（まだありません）"));
    partList.push("");
    partList.push(sqlInputElement().value.trim() || "（まだ書いていません）");
    if (lastRunSnapshot && lastRunSnapshot.kind === "error") {
      partList.push("エラー：" + lastRunSnapshot.message);
    }
    copyWithFeedback(buttonElement, partList.join("\n"), "コピーしました");
    return;
  }
  const problemItem = currentProblem();
  partList.push("SQLの問題でつまずいています。ヒントをください（答えそのものではなく、考え方のヒントをお願いします）。");
  partList.push("");
  partList.push(problemItem.prompt_text);
  partList.push(problemItem.hint_text);
  if (problemItem.chapter_number) {
    partList.push("参考にする本の章: 第" + problemItem.chapter_number + "章");
  }
  partList.push("");
  Object.keys(problemItem.tables).forEach((tableName) => {
    const tableDef = problemItem.tables[tableName];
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
 * 今の問題を演習画面に描く。
 *
 * 受け取る: なし
 * 返す: なし
 */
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
  getElement("outerTabExpected").hidden = isOn;
  getElement("levelBadge").hidden = isOn;
  // 実験室ではヒント・想定結果・進捗をしまい、表を消すボタンだけ出す
  if (isOn) {
    getElement("hintRow").hidden = true;
    getElement("levelBadge").textContent = "実験室";
    if (outerTabName === "expected") {
      switchOuterTab("table");
    }
  }
}

/**
 * 実験室の左カラムに、いまある表を描く。
 *
 * 受け取る: なし
 * 返す: なし（async）
 */
async function renderPlaygroundTables() {
  const tabBoxElement = getElement("tableTabs");
  const scrollElement = getElement("tableScroll");
  const footElement = getElement("tableFoot");
  try {
    playgroundTableNameList = await listPlaygroundTableNameList();
  } catch (listError) {
    playgroundTableNameList = [];
    tabBoxElement.innerHTML = "";
    scrollElement.innerHTML =
      '<p class="result-empty">' + escapeHtml(String(listError.message || listError)) + "</p>";
    footElement.textContent = "";
    return;
  }
  tabBoxElement.innerHTML = "";
  // 表が 1 つも無いときは作り方だけ案内する
  if (!playgroundTableNameList.length) {
    activePlaygroundTableName = null;
    scrollElement.innerHTML =
      '<p class="result-empty">まだ表がありません。エディタに CREATE TABLE を書いて「実行」してください。作った表は次の実行でも残ります。</p>';
    footElement.textContent = "表 0 件";
    renderKeywords();
    return;
  }
  if (
    !activePlaygroundTableName ||
    playgroundTableNameList.indexOf(activePlaygroundTableName) < 0
  ) {
    activePlaygroundTableName = playgroundTableNameList[0];
  }
  // 各表のタブを並べ、押した表の中身を左に出す
  playgroundTableNameList.forEach((tableName) => {
    const tabButton = document.createElement("button");
    tabButton.type = "button";
    tabButton.setAttribute("role", "tab");
    tabButton.setAttribute("aria-selected", tableName === activePlaygroundTableName ? "true" : "false");
    tabButton.textContent = tableName;
    tabButton.addEventListener("click", () => {
      activePlaygroundTableName = tableName;
      renderPlaygroundTables();
    });
    tabBoxElement.appendChild(tabButton);
  });
  try {
    const preview = await readPlaygroundTablePreview(activePlaygroundTableName);
    const columnMetaList = preview.columnNameList.map((columnName, columnIndex) => {
      const sampleValue = preview.rowValueList.length ? preview.rowValueList[0][columnIndex] : null;
      return {
        column_name: columnName,
        label_ja: "",
        value_kind: typeof sampleValue === "number" ? "num" : "txt",
      };
    });
    if (preview.columnNameList.length) {
      scrollElement.innerHTML = buildTableHtml(columnMetaList, preview.rowValueList);
    } else {
      scrollElement.innerHTML = '<p class="result-empty">列がありません。</p>';
    }
    footElement.textContent =
      activePlaygroundTableName + " ・ 表示 " + preview.rowValueList.length + "行（最大50行）";
  } catch (previewError) {
    scrollElement.innerHTML =
      '<p class="result-empty">' + escapeHtml(String(previewError.message || previewError)) + "</p>";
    footElement.textContent = "";
  }
  renderKeywords();
}

/**
 * 実験室画面を開く。
 *
 * 受け取る: なし
 * 返す: なし
 */
function showPlayground() {
  applyPlaygroundChrome(true);
  getElement("problemText").textContent =
    "問題はありません。CREATE TABLE で表を作り、INSERT や SELECT を続けて書けます。作った表は次の実行でも残ります。ページを閉じると消えます。";
  sqlInputElement().placeholder =
    "例: CREATE TABLE menus (id INTEGER, name TEXT, price INTEGER);";
  lastRunSnapshot = null;
  renderResultEmpty();
  renderKeywords();
  showExercise();
  renderPlaygroundTables();
  renderExpected();
  sqlInputElement().focus();
}

function renderProblem() {
  const problemItem = currentProblem();
  const badgeElement = getElement("levelBadge");
  const chapterLabel = problemItem.chapter_number ? " ・ 第" + problemItem.chapter_number + "章" : "";
  badgeElement.textContent = problemItem.rank_name + " " + problemItem.question_no + chapterLabel;
  badgeElement.setAttribute("data-rank", problemItem.rank_name);
  getElement("problemText").textContent = problemItem.prompt_text;
  getElement("problemHint").textContent = problemItem.hint_text;
  const hintRowElement = getElement("hintRow");
  if (hintRowElement) {
    hintRowElement.hidden = true;
  }
  const hintToggle = getElement("hintToggle");
  hintToggle.setAttribute("aria-expanded", "false");
  hintToggle.textContent = "💡 ヒントを見る";
  activeTableName = Object.keys(problemItem.tables)[0];
  renderTableTabs();
  renderTable();
  renderKeywords();
  lastRunSnapshot = null;
  renderResultEmpty();
  switchOuterTab("table");
  renderExpected();
  hideSuggest();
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
    return;
  }
  const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
  lastRunSnapshot = {
    kind: "playground",
    columnNameList: userResult.columnNameList,
    rowValueList: userResult.rowValueList,
    elapsedSec,
  };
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
      '<div class="table-scroll" style="max-height:220px">' +
      buildTableHtml(columnMetaList, userResult.rowValueList) +
      "</div>";
  } else {
    resultHtml +=
      '<p class="result-empty">結果の行はありませんでした。CREATE / INSERT / UPDATE だけなら、左のテーブル情報を見てください。</p>';
  }
  resultHtml += '<div class="result-actions">';
  resultHtml += '<button type="button" class="btn-action" id="excelCopy">Excel用コピー</button>';
  resultHtml += "</div>";
  bodyElement.innerHTML = resultHtml;
  getElement("liveRegion").textContent =
    "実行しました。" + userResult.rowValueList.length + "行です。表は次の実行でも残ります。";
  const excelButton = getElement("excelCopy");
  if (excelButton) {
    excelButton.addEventListener("click", () => {
      copyExcel(excelButton);
    });
  }
  await renderPlaygroundTables();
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
  let userResult;
  try {
    userResult = await runSqlOnFreshTables(problemItem.tables, sqlText);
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
      const modelResult = await runSqlOnFreshTables(problemItem.tables, problemItem.model_sql);
      isCorrect = resultsMatch(userResult, modelResult, problemItem.model_sql);
    } catch (modelError) {
      isCorrect = false;
    }
  }
  const runKind = problemItem.judge_enabled ? (isCorrect ? "ok" : "wrong") : "sandbox";
  lastRunSnapshot = {
    kind: runKind,
    columnNameList: userResult.columnNameList,
    rowValueList: userResult.rowValueList,
    elapsedSec,
  };
  if (isCorrect) {
    markProblemDone(problemItem.problem_id);
  }
  const columnMetaList = columnMetaFromResult(
    problemItem,
    userResult.columnNameList,
    userResult.rowValueList
  );
  let resultHtml = '<div class="verdict">';
  if (!problemItem.judge_enabled) {
    resultHtml +=
      '<span class="badge-ok">実行しました</span><span class="result-meta">' +
      userResult.rowValueList.length +
      "行 ・ 実行時間 " +
      elapsedSec +
      "秒（判定なし・表は次の実行で初期化されます）</span>";
  } else if (isCorrect) {
    resultHtml +=
      '<span class="badge-ok">正解！</span><span class="result-meta">' +
      userResult.rowValueList.length +
      "行取得 ・ 実行時間 " +
      elapsedSec +
      "秒</span>";
  } else {
    resultHtml +=
      '<span class="badge-ng">想定結果と違います</span><button type="button" class="btn-action btn-ai" id="aiHintBtn">🤖 AIにヒントをもらう</button><span class="result-meta">' +
      userResult.rowValueList.length +
      "行取得 ・ 実行時間 " +
      elapsedSec +
      "秒</span>";
  }
  resultHtml += "</div>";
  if (userResult.columnNameList.length) {
    resultHtml +=
      '<div class="table-scroll" style="max-height:220px">' +
      buildTableHtml(columnMetaList, userResult.rowValueList) +
      "</div>";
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
      "実行しました。" + userResult.rowValueList.length + "行です。表は次の実行で初期化されます。";
  } else {
    getElement("liveRegion").textContent = isCorrect
      ? "正解です。" + userResult.rowValueList.length + "行取得しました。"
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
  sqlInputElement().value = "";
  sqlInputElement().placeholder = "ここにSQLを書いてください";
  syncLineNumbers();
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
      Object.keys(problemItem.tables).join(" ＋ ") +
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
            Object.keys(problemItem.tables).join(" ＋ ") +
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
  getElement("resetPlaygroundBtn").addEventListener("click", async () => {
    const willClear = window.confirm("実験室の表を全部消します。元に戻せません。");
    // やめるを押したときは何もしない
    if (!willClear) {
      return;
    }
    try {
      await resetPlaygroundSchema();
      lastRunSnapshot = null;
      renderResultEmpty();
      await renderPlaygroundTables();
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
    sqlInputElement().value = "";
    lastRunSnapshot = null;
    syncLineNumbers();
    hideSuggest();
    renderResultEmpty();
    switchOuterTab("run");
    sqlInputElement().focus();
  });
  getElement("aiOutput").addEventListener("click", function onAiOutput() {
    copyAiPrompt(this);
  });
  const inputElement = sqlInputElement();
  inputElement.addEventListener("input", () => {
    syncLineNumbers();
    updateSuggest();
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
      if (keyEvent.key === "Tab" || keyEvent.key === "Enter") {
        keyEvent.preventDefault();
        const chosen = suggestCandidateList[suggestActiveIndex] || suggestCandidateList[0];
        if (chosen) {
          completeTypedWord(chosen);
        }
        return;
      }
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        hideSuggest();
        return;
      }
    }
    if (keyEvent.key === "Tab") {
      keyEvent.preventDefault();
      const startPos = inputElement.selectionStart;
      const endPos = inputElement.selectionEnd;
      inputElement.value =
        inputElement.value.slice(0, startPos) + "  " + inputElement.value.slice(endPos);
      inputElement.setSelectionRange(startPos + 2, startPos + 2);
      syncLineNumbers();
    }
  });
  inputElement.addEventListener("click", () => {
    updateSuggest();
  });
  inputElement.addEventListener("keyup", (keyEvent) => {
    if (
      keyEvent.key === "ArrowLeft" ||
      keyEvent.key === "ArrowRight" ||
      keyEvent.key === "Home" ||
      keyEvent.key === "End"
    ) {
      updateSuggest();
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
