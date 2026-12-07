// npm test (web): limited() and forRequest() stop heavy reads (db.ts). No database: the reads are stand-ins with
// postgres.js's shape, a promise that runs when awaited and a cancel() that fails it the way the database does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiError, browserLeft, forRequest, limited, ReadStopped } from "./db.ts";

function read<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const answer = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  const q = {
    sent: false,
    cancelled: false,
    then<A = T, B = never>(onDone?: ((v: T) => A | PromiseLike<A>) | null, onFail?: ((e: unknown) => B | PromiseLike<B>) | null) {
      q.sent = true;
      return answer.then(onDone, onFail);
    },
    cancel() {
      q.cancelled = true;
      reject(Object.assign(new Error("canceling statement due to user request"), { code: "57014" }));
    },
    resolve: (value: T) => resolve(value),
    reject: (error: unknown) => reject(error),
  };
  return q;
}

const request = (signal: AbortSignal) => new Request("http://localhost/api/blocks", { signal });

test("a read that answers in time passes its rows through", async () => {
  const q = read<number[]>();
  const rows = limited(q, 1_000);
  q.resolve([1, 2]);
  assert.deepEqual(await rows, [1, 2]);
  assert.equal(q.cancelled, false);
});

test("a read past its limit is cancelled and fails as slow", async () => {
  const q = read<number[]>();
  await assert.rejects(limited(q, 20), (e: unknown) => e instanceof ReadStopped && e.why === "slow");
  assert.equal(q.cancelled, true);
});

test("a database error that is not a stop comes through as it is", async () => {
  const q = read<number[]>();
  const rows = limited(q, 1_000);
  const error = new Error("relation does not exist");
  q.reject(error);
  await assert.rejects(rows, (e: unknown) => e === error);
});

test("leaving cancels the request's reads, and the answer is a quiet 499", async () => {
  const leave = new AbortController();
  const q = read<number[]>();
  const rows = forRequest(request(leave.signal), () => limited(q, 1_000));
  leave.abort();
  const error = await rows.then(() => null, (e: unknown) => e);
  assert.equal(q.cancelled, true);
  assert.ok(browserLeft(error));
  assert.equal(apiError(error).status, 499);
});

test("a read asked for after the browser left is never sent", async () => {
  const leave = new AbortController();
  leave.abort();
  const q = read<number[]>();
  await assert.rejects(forRequest(request(leave.signal), () => limited(q, 1_000)), (e: unknown) => browserLeft(e));
  assert.equal(q.sent, false);
});

test("outside a request only the time limit applies, and a slow read is a 503 like any failure", async () => {
  const q = read<number[]>();
  const error = await limited(q, 20).then(() => null, (e: unknown) => e);
  assert.equal(browserLeft(error), false);
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(apiError(error).status, 503);
  } finally {
    console.error = original;
  }
});
