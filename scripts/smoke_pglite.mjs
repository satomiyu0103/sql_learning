/**
 * ローカル確認用: PGlite で SELECT 1 と OFFSET-FETCH が通るかを見る。
 * 使い方: node scripts/smoke_pglite.mjs
 */
import { PGlite } from "../public/vendor/pglite/index.js";

const database = new PGlite();
if (database.waitReady) {
  await database.waitReady;
}

const oneResult = await database.query("SELECT 1 AS n");
console.log("select1", JSON.stringify(oneResult.rows));

await database.exec("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
await database.exec("CREATE TABLE books (id INTEGER, name TEXT);");
await database.query("INSERT INTO books (id, name) VALUES ($1, $2)", [1, "A"]);
await database.query("INSERT INTO books (id, name) VALUES ($1, $2)", [2, "B"]);
await database.query("INSERT INTO books (id, name) VALUES ($1, $2)", [3, "C"]);
const pageResult = await database.query(
  "SELECT id FROM books ORDER BY id OFFSET 0 ROWS FETCH NEXT 2 ROWS ONLY"
);
console.log("offset_fetch", JSON.stringify(pageResult.rows));

await database.exec("UPDATE books SET name = 'Z' WHERE id = 1;");
const afterUpdate = await database.query("SELECT name FROM books WHERE id = 1");
console.log("after_update", JSON.stringify(afterUpdate.rows));

await database.exec("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
await database.exec("CREATE TABLE books (id INTEGER, name TEXT);");
await database.query("INSERT INTO books (id, name) VALUES ($1, $2)", [1, "A"]);
const afterReset = await database.query("SELECT name FROM books WHERE id = 1");
console.log("after_reset", JSON.stringify(afterReset.rows));

if (JSON.stringify(oneResult.rows) !== JSON.stringify([{ n: 1 }])) {
  throw new Error("SELECT 1 failed");
}
if (JSON.stringify(pageResult.rows) !== JSON.stringify([{ id: 1 }, { id: 2 }])) {
  throw new Error("OFFSET FETCH failed");
}
if (JSON.stringify(afterReset.rows) !== JSON.stringify([{ name: "A" }])) {
  throw new Error("reset after UPDATE failed");
}
console.log("smoke_ok");
