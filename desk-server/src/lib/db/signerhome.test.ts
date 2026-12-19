/** One signer per wallet pair: with two copies of the desk on one database, only the named copy may send. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "./db.server.ts";
import { claimSignerHome, maySign, signerHome } from "./signerhome.server.ts";
import { memDb } from "./testdb.ts";

test("signer home: no database or no claim leaves a lone copy free to sign", async () => {
  assert.deepEqual(await maySign(null, "local"), { ok: true });
  const db = await memDb(); await migrate(db);
  assert.equal(await signerHome(db), null);
  assert.deepEqual(await maySign(Promise.resolve(db), "local"), { ok: true });
});

test("signer home: once a copy claims it, only that copy signs; the claim can move", async () => {
  const db = await memDb(); await migrate(db);
  await claimSignerHome(db, "cloud");
  assert.equal(await signerHome(db), "cloud");
  assert.deepEqual(await maySign(Promise.resolve(db), "cloud"), { ok: true });
  const no = await maySign(Promise.resolve(db), "local");
  assert.equal(no.ok, false);
  assert.match(no.ok ? "" : no.detail, /cloud/);
  await claimSignerHome(db, "local");
  assert.deepEqual(await maySign(Promise.resolve(db), "local"), { ok: true });
  assert.equal((await maySign(Promise.resolve(db), "cloud")).ok, false);
});

test("signer home: if the database cannot be read, nothing is signed (fail closed)", async () => {
  const r = await maySign(Promise.reject(new Error("password authentication failed")), "cloud");
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.ok ? "" : r.detail, /password/);
  await assert.rejects(claimSignerHome(await memDb().then(async (d) => { await migrate(d); return d; }), "  "));
});
