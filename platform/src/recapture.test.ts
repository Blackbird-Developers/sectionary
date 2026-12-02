import { test } from "node:test";
import assert from "node:assert/strict";
import { carriedLine, NOTHING_CARRIED } from "../../web/src/server/recapture.ts";

// What carryReviews does to the database is checked end to end by web/scripts/review-acceptance.mts
// (section 16): it needs a page, two captures of it and reviews. It runs when a recapture is approved
// (web/src/server/recapture.ts); this is the line npm run approve prints.

test("an approval run says what a recapture did to reviews, and nothing when it did nothing", () => {
  assert.equal(carriedLine(NOTHING_CARRIED), "");
  assert.equal(carriedLine({ hides: 1, types: 0, reopened: 0, gone: 0 }), "1 hide carried to the new captures");
  assert.equal(carriedLine({ hides: 4, types: 1, reopened: 2, gone: 1 }),
    "4 hides and 1 hand-set type carried to the new captures, 2 reviews waiting on blocks that changed, 1 decision with no block left to look at");
  assert.equal(carriedLine({ hides: 0, types: 2, reopened: 1, gone: 0 }), "2 hand-set types carried to the new captures, 1 review waiting on blocks that changed");
});
