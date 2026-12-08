/**
 * 5 問の模範解答が正解判定になり、違う SQL は不正解になることを見る。
 * 使い方: node scripts/verify_problems.mjs
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  startSqlEngine,
  runSqlOnFreshTables,
  resultsMatch,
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

const sandboxItem = problemFile.problems.find((item) => item.problem_id === "sandbox");
const updateResult = await runSqlOnFreshTables(
  sandboxItem.tables,
  "UPDATE employees SET salary = 1; SELECT salary FROM employees ORDER BY id OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY;"
);
if (updateResult.rowValueList[0][0] !== 1) {
  throw new Error("sandbox UPDATE did not change this run");
}
const resetResult = await runSqlOnFreshTables(
  sandboxItem.tables,
  "SELECT salary FROM employees WHERE id = 1;"
);
if (resetResult.rowValueList[0][0] !== 420000) {
  throw new Error("sandbox did not reset after UPDATE");
}
console.log("sandbox_update_reset_ok", resetResult.rowValueList[0][0]);
console.log("verify_ok");
