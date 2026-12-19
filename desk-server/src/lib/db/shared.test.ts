/** A database that refuses the connection must not crash the server, and the next request must try again. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedDb } from "./db.server.ts";

test("sharedDb: a refused connection is an error for the caller, never an unhandled crash, and is retried", async () => {
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://nobody:wrong@127.0.0.1:1/none?connect_timeout=2";
  let unhandled = 0;
  const onUnhandled = () => { unhandled++; };
  process.on("unhandledRejection", onUnhandled);
  try {
    sharedDb(); // started at module load by the store, with nobody awaiting it yet
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(unhandled, 0, "a failed connection must not become an unhandled rejection");
    const again = sharedDb();
    assert.ok(again);
    await assert.rejects(again);
    const third = sharedDb();
    assert.notEqual(third, again, "after a failure the next call starts a fresh attempt");
    await assert.rejects(third!);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
  }
});
