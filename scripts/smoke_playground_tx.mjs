/**
 * 実験室の BEGIN / COMMIT / 失敗時 ROLLBACK / 直前の表に戻す を確認する。
 * 使い方: node scripts/smoke_playground_tx.mjs
 */
import {
  resetPlaygroundSchema,
  runPlaygroundSqlText,
  listPlaygroundObjectList,
  restorePlaygroundLastRun,
  isPlaygroundTransactionOpen,
} from "../public/sql-engine.js";

function assertEqual(label, actualValue, expectedValue) {
  const actualText = JSON.stringify(actualValue);
  const expectedText = JSON.stringify(expectedValue);
  if (actualText !== expectedText) {
    throw new Error(label + " expected " + expectedText + " got " + actualText);
  }
}

await resetPlaygroundSchema();
await runPlaygroundSqlText("CREATE TABLE menus (id INTEGER, name TEXT); INSERT INTO menus VALUES (1, 'A');");

let failedAsExpected = false;
try {
  await runPlaygroundSqlText("BEGIN; DELETE FROM menus; SELECT * FROM no_such_table;");
} catch (runError) {
  failedAsExpected = /does not exist/i.test(String(runError.message || runError));
  if (!/取り消しました/.test(String(runError.message || runError))) {
    throw new Error("error message should mention rollback");
  }
}
if (!failedAsExpected) {
  throw new Error("bad SQL should fail");
}

const afterErrorList = await listPlaygroundObjectList();
assertEqual(
  "tables_after_aborted_begin",
  afterErrorList.map((objectItem) => objectItem.objectName),
  ["menus"]
);
assertEqual("tx_closed_after_error", isPlaygroundTransactionOpen(), false);

const afterErrorSelect = await runPlaygroundSqlText("SELECT count(*)::int AS n FROM menus;");
assertEqual("row_kept_after_aborted_begin", afterErrorSelect.rowValueList, [[1]]);

await runPlaygroundSqlText("BEGIN; DELETE FROM menus; COMMIT;");
const afterCommit = await runPlaygroundSqlText("SELECT count(*)::int AS n FROM menus;");
assertEqual("row_gone_after_commit", afterCommit.rowValueList, [[0]]);

await restorePlaygroundLastRun();
const afterUndo = await runPlaygroundSqlText("SELECT count(*)::int AS n FROM menus;");
assertEqual("row_restored_after_undo", afterUndo.rowValueList, [[1]]);

const isolationResult = await runPlaygroundSqlText(
  "BEGIN; SET TRANSACTION ISOLATION LEVEL REPEATABLE READ; COMMIT;"
);
assertEqual("isolation_commit_ok", isolationResult.transactionOpen, false);

console.log("smoke_playground_tx_ok");
