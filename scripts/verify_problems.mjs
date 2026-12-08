/**
 * 5 問の模範解答が正解判定になり、実験室の表が次の実行でも残ることを見る。
 * 使い方: node scripts/verify_problems.mjs
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  startSqlEngine,
  runSqlOnFreshTables,
  resultsMatch,
  runPlaygroundSqlText,
  listPlaygroundTableNameList,
  resetPlaygroundSchema,
} from "../public/sql-engine.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const problemJsonPath = join(scriptDir, "../public/problems.json");
const problemFile = JSON.parse(await readFile(problemJsonPath, "utf8"));

await startSqlEngine();

const judgedList = problemFile.problems.filter((item) => item.judge_enabled);
for (const problemItem of judgedList) {
  const modelResult = await runSqlOnFreshTables(problemItem.tables, problemItem.model_sql);
  const selfMatch = resultsMatch(modelResult, modelResult, problemItem.model_sql);
  if (!selfMatch) {
    throw new Error(problemItem.problem_id + " self match failed");
  }
  const wrongResult = await runSqlOnFreshTables(problemItem.tables, "SELECT 1 AS n");
  const wrongMatch = resultsMatch(wrongResult, modelResult, problemItem.model_sql);
  if (wrongMatch) {
    throw new Error(problemItem.problem_id + " wrong SQL was judged correct");
  }
  console.log(
    "ok",
    problemItem.problem_id,
    "rows",
    modelResult.rowValueList.length,
    "cols",
    modelResult.columnNameList.join(",")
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
console.log("verify_ok");
