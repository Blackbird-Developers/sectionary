// npm test (web): the time machine's calendar (lib/capture-calendar.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { capturesByDay, dayKey, dayKeyOf, monthNumber, monthOf, monthWeeks, nextCaptureMonth } from "../lib/capture-calendar.ts";

/** A capture at a local time, so the tests read the same in every time zone. */
const at = (y: number, m: number, d: number, h = 12) => ({ capturedAt: new Date(y, m - 1, d, h).toISOString() });
// Newest first, as the time machine lists them.
const captures = [at(2026, 12, 21), at(2026, 11, 24, 17), at(2026, 11, 24, 9), at(2026, 11, 18), at(2026, 9, 30)];

test("a month is whole weeks from Monday, with the days around it marked as outside", () => {
  const weeks = monthWeeks(2026, 10); // November 2026 starts on a Sunday
  assert.equal(weeks.length, 6);
  assert.ok(weeks.every((w) => w.length === 7));
  assert.deepEqual([weeks[0][0].d, weeks[0][0].m, weeks[0][0].inMonth], [26, 9, false]);
  assert.deepEqual([weeks[0][6].d, weeks[0][6].inMonth], [1, true]);
  assert.deepEqual([weeks[5][0].d, weeks[5][0].inMonth], [30, true]);
  assert.equal(weeks.flat().filter((d) => d.inMonth).length, 30);
  // A month that starts on a Monday and fills four weeks exactly has no days around it.
  const feb = monthWeeks(2027, 1);
  assert.equal(feb.length, 4);
  assert.ok(feb.flat().every((d) => d.inMonth));
});

test("December's last week runs into January of the next year", () => {
  const last = monthWeeks(2026, 11).at(-1)!;
  assert.deepEqual([last[0].d, last[0].m, last[0].y], [28, 11, 2026]);
  assert.deepEqual([last[6].d, last[6].m, last[6].y, last[6].inMonth], [3, 0, 2027, false]);
});

test("captures are grouped under the day they were taken, a day's latest first", () => {
  const days = capturesByDay(captures);
  assert.equal(days.size, 4);
  assert.deepEqual(days.get(dayKey(2026, 10, 24)), [1, 2]);
  assert.deepEqual(days.get(dayKey(2026, 8, 30)), [4]);
  assert.equal(days.get(dayKey(2026, 10, 25)), undefined);
  assert.equal(dayKeyOf(captures[0].capturedAt), dayKey(2026, 11, 21));
});

test("the arrows go to the nearest month with a capture, and nowhere past the first and last", () => {
  const nov = monthNumber(2026, 10);
  assert.equal(monthOf(captures[1].capturedAt), nov);
  assert.equal(nextCaptureMonth(captures, nov, -1), monthNumber(2026, 8)); // October has none
  assert.equal(nextCaptureMonth(captures, nov, 1), monthNumber(2026, 11));
  assert.equal(nextCaptureMonth(captures, monthNumber(2026, 8), -1), null);
  assert.equal(nextCaptureMonth(captures, monthNumber(2026, 11), 1), null);
  assert.equal(nextCaptureMonth([], nov, 1), null);
});
