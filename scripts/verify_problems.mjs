/**
 * 問題 JSON の problem_id 重複と、模範解答の判定（自己一致・別 SQL は不正解）を見る。
 * 使い方: node scripts/verify_problems.mjs
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  startSqlEngine,
  runProblemSqlWithSnapshots,
  judgeProblemRun,
  problemJudgeModeOf,
  runPlaygroundSqlText,
  listPlaygroundTableNameList,
  resetPlaygroundSchema,
} from "../public/sql-engine.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const problemJsonPath = join(scriptDir, "../public/problems.json");
const problemFile = JSON.parse(await readFile(problemJsonPath, "utf8"));

/**
 * 同じ problem_id が2つ以上ないか見る。進捗の保存キーが id なので、重複すると解けた記録がずれる。
 *
 * 受け取る: problemItemList
 * 返す: なし（重複があれば throw）
 */
function throwIfProblemIdDuplicated(problemItemList) {
  const seenProblemIdSet = new Set();
  // 各問題の id を順に見て、すでに出た id なら止める
  for (const problemItem of problemItemList) {
    const problemId = problemItem.problem_id;
    // 同じ id が2回目なら、JSON を直す必要がある
    if (seenProblemIdSet.has(problemId)) {
      throw new Error("duplicate problem_id: " + problemId);
    }
    seenProblemIdSet.add(problemId);
  }
}

throwIfProblemIdDuplicated(problemFile.problems);

await startSqlEngine();

/**
 * わざと違う SQL を返す。結果表の問は別の SELECT、表や定義の問は余計な表を作る。
 *
 * 受け取る: problemItem
 * 返す: SQL 文字列
 */
function wrongSqlFor(problemItem) {
  const judgeMode = problemJudgeModeOf(problemItem);
  // 全表や定義で判定する問は、SELECT だけでは中身が変わらないことがある
  if (judgeMode === "table_state" || judgeMode === "catalog") {
    return "CREATE TABLE verify_wrong_marker (id INTEGER);";
  }
  return "SELECT 1 AS n";
}

const judgedList = problemFile.problems.filter((problemItem) => problemItem.judge_enabled);
// 各問題について、模範は自分自身と一致し、別の SQL は不一致になることを見る
for (const problemItem of judgedList) {
  const tableMap = problemItem.tables || {};
  const modelSnapshot = await runProblemSqlWithSnapshots(tableMap, problemItem.model_sql);
  const selfMatch = judgeProblemRun(problemItem, modelSnapshot, modelSnapshot);
  // 模範 SQL が自分自身で不正解なら、判定か JSON が壊れている
  if (!selfMatch) {
    throw new Error(problemItem.problem_id + " self match failed (" + problemJudgeModeOf(problemItem) + ")");
  }
  const wrongSnapshot = await runProblemSqlWithSnapshots(tableMap, wrongSqlFor(problemItem));
  const wrongMatch = judgeProblemRun(problemItem, wrongSnapshot, modelSnapshot);
  // 関係ない SQL が正解になると、判定が緩すぎる
  if (wrongMatch) {
    throw new Error(problemItem.problem_id + " wrong SQL was judged correct");
  }
  console.log(
    "ok",
    problemItem.problem_id,
    problemJudgeModeOf(problemItem),
    "rows",
    modelSnapshot.rowValueList.length,
    "tables",
    Object.keys(modelSnapshot.tableStateMap).join(",")
  );
}

await resetPlaygroundSchema();
await runPlaygroundSqlText(
  "CREATE TABLE menus (id INTEGER, name TEXT); INSERT INTO menus VALUES (1, 'latte');"
);
const afterCreate = await listPlaygroundTableNameList();
if (afterCreate.indexOf("menus") < 0) {
  throw new Error("playground CREATE TABLE did not persist in list");
}
const secondRun = await runPlaygroundSqlText("SELECT name FROM menus");
if (!secondRun.rowValueList.length || secondRun.rowValueList[0][0] !== "latte") {
  throw new Error("playground table did not survive the next SQL");
}
await resetPlaygroundSchema();
const afterReset = await listPlaygroundTableNameList();
if (afterReset.length) {
  throw new Error("playground reset left tables");
}
console.log("playground_persist_ok");
console.log("verify_ok", judgedList.length);
