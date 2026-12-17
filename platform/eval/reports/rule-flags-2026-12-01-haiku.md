# Capture rules against the 26 Nov 2026 AI review

The numbers behind `RULE_LIMITS` and `RULES_MAY_HIDE` in `web/src/lib/review-rules.ts` (block-review brief, section 7: "check each rule against the Haiku answers first"). Measured on 1 Dec 2026.

## What was measured

- **The answers:** the review of 26 Nov 2026 by Claude Haiku 5.5 (`full/answers.jsonl` in the run's folder, `_tmp/block-review/` on Ben's PC; not in the repo): 26,309 blocks, every block the Blocks page showed and the stand-ins that came up as blocks were hidden. Each is keep, hide or retake, with the review's own issue label.
- **The blocks:** the run's own listings of the wall (`full/blocks*.json`, as `/api/blocks` gave them) and the screenshots it sent to the model (`full/img/<id>.jpg`, fitted inside 1,024px). 1,156 hidden stand-ins of the first round are in no listing that was kept, so 25,153 blocks are measured.
- **How:** `npm run rule-flags -- --measure full/answers.jsonl --blocks full --images full/img`. No database. It reads all 25,153 screenshots in about half a minute.

## What it says

- **blank: safe to flag, and safe to hide.** The brief's rule (no text, under 1% differing) flags 20 blocks and the review kept none, but it misses most blank captures: a failed capture usually still has its text in the page. A screenshot of one flat colour (under 0.1% differing), text or not, is 230 blocks: 216 hidden or sent for a retake, 14 kept. **All 14 were looked at on 1 Dec and all 14 are blank** (solid white, black or cream): the review kept them from their text ("screenshot is all black, but the header text shows a complete navigation bar"). So nothing the rule flags is good content. With text the line must stay low: between 0.36% and 1% the flat blocks the review kept are designed empty carts ("Your cart is empty" and a button), 21 of the 22. The rule now takes both: one flat colour whatever the text, or under 1% with no text. 234 flags.
- **sliver: safe, and nearly silent.** Under 40px with no text, image or video is one block in 25,153. Under 60px it is nine, all hidden by the review; at 80px a kept block comes in. The rule moved from 40 to 60. What the review called a tiny fragment (1,125) nearly always has a word or a logo in it, and no height rule can see that: allow any text and the rule is wrong about a third of the time. Those need a person or a model.
- **whole-page: cannot be confirmed by this review, and must never hide.** Over three screens is 748 blocks and the review kept 605 (81%). Most are long product grids, which its instructions said to keep; it also kept whole product pages and whole home pages cut as one block ("Complete desktop product page with gallery, price, add-to-cart and details", 14,217px), which the brief calls a fault. No height separates them: over fifteen screens it still kept 63%. The review had no label for this fault, so it cannot say the rule is right. The rule stays as the brief wrote it and only flags; what people decide on its flags is its measure from here on (`npm run rule-flags -- --measure`, with no file, reads those decisions).

## The numbers

Answers: the review's `full/answers.jsonl`. 25,153 reviewed blocks measured (4,995 hide, 925 retake, 19,233 keep); 1,156 answered blocks could not be found and are left out.
Rules as they stand: blank is a screenshot of one flat colour (under 0.1% of its pixels differing) or, on a block with no text, under 1%; whole-page is over 3 screens (900px desktop, 812px mobile); sliver is under 60px with no text, image or video.

| Rule | Flags | Answered hide | Answered retake | Answered keep | Kept share |
|---|---|---|---|---|---|
| blank | 234 | 26 | 194 | 14 | 6.0% |
| whole-page | 748 | 78 | 65 | 605 | 80.9% |
| sliver | 9 | 9 | 0 | 0 | 0.0% |

Kept share: of the reviewed blocks a rule flags, the share the review kept. A flag on a kept block costs a reviewer a press; a hide by rule would take that share of good content off the wall. A retake answer is a bad capture, so the flag was right.

| Rule | The review found this fault in | Of those, the rule flags |
|---|---|---|
| blank | 579 (blank, not-loaded, mostly-empty) | 212 (36.6%) |
| whole-page | 0 (whole-page) | 0 (n/a) |
| sliver | 1,125 (sliver, tiny-fragment) | 2 (0.2%) |

A review's own labels are kept as given, so the second table only counts the labels listed. A low share there means the fault is one a person or a model sees and this rule does not.

## At other thresholds

One limit moved at a time; **bold** is where the rule stands.

| Rule | Flags | Answered hide | Answered retake | Answered keep | Kept share |
|---|---|---|---|---|---|
| blank: one flat colour, with or without text: under 0.05% differing | 227 | 26 | 187 | 14 | 6.2% |
| **blank: one flat colour, with or without text: under 0.1% differing** | 230 | 26 | 190 | 14 | 6.1% |
| blank: one flat colour, with or without text: under 0.2% differing | 235 | 27 | 194 | 14 | 6.0% |
| blank: one flat colour, with or without text: under 0.5% differing | 255 | 39 | 199 | 17 | 6.7% |
| blank: one flat colour, with or without text: under 1% differing | 322 | 74 | 212 | 36 | 11.2% |
| blank: no text: under 0.5% differing | 17 | 0 | 17 | 0 | 0.0% |
| **blank: no text: under 1% differing** | 20 | 0 | 20 | 0 | 0.0% |
| blank: no text: under 2% differing | 21 | 1 | 20 | 0 | 0.0% |
| blank: no text: under 3% differing | 28 | 5 | 23 | 0 | 0.0% |
| blank: no text: under 5% differing | 52 | 27 | 23 | 2 | 3.8% |
| sliver: under 40px, no text, image or video | 1 | 1 | 0 | 0 | 0.0% |
| sliver: under 50px, no text, image or video | 6 | 6 | 0 | 0 | 0.0% |
| **sliver: under 60px, no text, image or video** | 9 | 9 | 0 | 0 | 0.0% |
| sliver: under 80px, no text, image or video | 13 | 12 | 0 | 1 | 7.7% |
| sliver: under 100px, no text, image or video | 30 | 25 | 2 | 3 | 10.0% |
| **whole-page: over 3 screens** | 748 | 78 | 65 | 605 | 80.9% |
| whole-page: over 4 screens | 585 | 66 | 54 | 465 | 79.5% |
| whole-page: over 5 screens | 459 | 56 | 46 | 357 | 77.8% |
| whole-page: over 6 screens | 381 | 51 | 37 | 293 | 76.9% |
| whole-page: over 8 screens | 240 | 34 | 30 | 176 | 73.3% |
| whole-page: over 10 screens | 152 | 23 | 24 | 105 | 69.1% |
| whole-page: over 15 screens | 57 | 11 | 10 | 36 | 63.2% |
