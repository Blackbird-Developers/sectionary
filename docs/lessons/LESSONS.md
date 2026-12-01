# What the learner has learned

Updated 2026-12-01 from 21 review decisions by leke (2026-11-30 to 2026-12-01). The model has read 21 of them so far; it has cost $0.10 in all.

Written by `npm run learn` (platform/src/learn.ts) from the team's decisions in the review app. It never reviews a block itself. The changes it proposes below wait for a person to approve them; nothing here is applied by itself.

## Latest

Nearly the whole batch is blank white blocks on three stores: very thin collection-grid strips (l-r-g.com, getwelly.com) and one blank block covering 98% of a very long page (apprvlnyc.com). The team hid blank blocks and cancelled every retake the app opened for them, so a harvester check that never saves a flat white block would save the most work. Many decisions were hidden then kept again, or changed and undone, so it is unclear what the team wants for blank blocks. One type correction (aquilosports.com) looks wrong from the screenshot.

## Why blocks come out bad

### Thin blank strips saved as grid blocks

- **Seen:** 13 decision(s), issue `blank`, medium confidence. First 2026-12-01, last 2026-12-01.
- **What goes wrong:** A block that is only white is saved and typed as a collection-grid. It is very thin (64px and 88px) on pages 4000 to 7000px tall, so nothing is visible on the wall.
- **Likely cause:** The product grid had not loaded when the page was captured (lazy images or products), so the section collapsed to a strip. The cutter still saved the strip as a block. Same result with two cutters (shopify-sections and semantic+refine), so it is not one cutter's mistake.
- **Proposed fix (harvester):** Before the screenshot, scroll the whole page slowly and wait for images and product cards to load. Before saving each block, check whether it is a single flat colour. If it is, do not save it. If it was a grid or product section, recapture that page once at the end of the same run instead of saving the blank block. Do not save a collection-grid under about 100px tall.
- **Stores:** l-r-g.com, getwelly.com

### Blank page saved as one giant block

- **Seen:** 6 decision(s), issue `whole-page`, low confidence. First 2026-12-01, last 2026-12-01.
- **What goes wrong:** A white block of 28106px, 98% of a 28623px home page, was saved as a single block. It was typed usp-bar and then changed to video, size-guide and back to usp-bar. Nobody hid it.
- **Likely cause:** The page rendered blank, or the content had not appeared (reveal-on-scroll, preloader), and the page is unusually tall. The semantic cut found no sections, so it saved the whole page as one block.
- **Proposed fix (harvester):** After capture, check whether the page screenshot is mostly one flat colour. If it is, scroll through the page to trigger lazy content and capture again. If it is still blank, save no blocks and flag the page. Never save a single block taller than about 90% of the page without a content check. Treat a page over about 20000px as suspect and check that it is not an endless scroll.
- **Stores:** apprvlnyc.com

### Choosing 'blank' opens a retake that the team cancels

- **Seen:** 4 decision(s), issue `blank`, medium confidence. First 2026-12-01, last 2026-12-01.
- **What goes wrong:** When a block is marked blank, the app hides it and opens a page retake automatically. The team cancelled it with 'No retake needed' every time (4 of 4).
- **Likely cause:** The app assumes blank means a bad capture. Retakes recapture the whole store and are expensive, and the team does not want them for these blocks.
- **Proposed fix (review-app):** Do not open a retake automatically on 'blank'. Only hide the block and offer 'Ask for retake' as a separate choice. Or ask first.
- **Stores:** l-r-g.com, getwelly.com

## Store notes for retakes

`npm run retakes` prints these beside each store.

| Store | What the retake should do | Why |
| --- | --- | --- |
| apprvlnyc.com | Check that the page really renders at 1440px. Scroll through to trigger content that shows on scroll. If it stays blank, save no blocks. | The home page is 28623px tall and the saved block is blank over almost all of it. |
| getwelly.com | Wait for the top of the page (header, announcement bar) to draw before capturing. Check whether it is a sticky or transparent header. Skip the block if it is still flat white. | The home page has a blank 64px block at the very top (0px). One decision changed its type from header-navigation to collection-grid, so it may be a header or bar that did not draw. |
| l-r-g.com | Scroll the page slowly and wait for product images before capturing. If a collection-grid is still blank, do not save it. | On /collections/new-tees the collection-grid at 320px from the top is blank and only 88px tall. The team hid all 4 collection-grid blocks of the store (desktop) as 'the section is blank', so the grid probably does not load on every page. |

## How the team decides

- The team does not want a page retake for a blank block. It cancels the one opened automatically ('No retake needed') and keeps the block hidden. _(seen 4)_
- The team hides a blank (empty white) section, and hides every copy in the store when the whole section is blank there. _(seen 3)_

## Types people correct

| Tagger said | People said | Seen | The tagger should be told |
| --- | --- | --- | --- |
| any type guess on a blank block | no type (blank) | 5 | If the block image is plain white with no visible content, do not give it a type such as collection-grid, usp-bar or header-navigation; mark it blank. |

## Questions for the team

- Blank blocks were hidden and also kept (kept: e558c461, 1028a603, 06e34f1b; hidden: b51cccff, 7a34421f). Should a blank block stay on the wall, or always be hidden? Were the 'kept' ones tests of the undo buttons?
- Why were the automatic retakes cancelled with 'No retake needed'? Is it because the retake costs too much, or because the blank is how the store really looks?
- The 28106px block on apprvlnyc.com was retyped four times (video twice undone, size-guide, usp-bar) but never hidden. Is the live page really blank, and should the block be hidden or retaken?
- r:0e98dd2d changed a featured-collection to testimonials, but the screenshot shows product cards with names and prices. Is that a slip, or is there a reason?
- The getwelly.com block at the top is blank. Was it a header that did not draw, or a collection-grid? We cannot tell from the screenshot.
- r:905bbe53 has the comment 'test'. Are the l-r-g.com hide/keep/undo decisions mostly testing the app? If so, we have only counted them as weak evidence.

## Numbers

- Decisions: 21, retag 8, hide 5, keep 4, retake 4. Undone: 9. With a comment: 6. AI decisions overturned: 0.
- Problems by issue: blank 5, wrong-type 3, other 1.
- By page type: home 7, collection 2. By device: desktop 9.
- By how the page was cut: semantic 4, shopify-sections 3, semantic+refine 2.
- By block type: collection-grid 4, usp-bar 4, testimonials 1.
- Stores with the most problems: apprvlnyc.com 4, getwelly.com 2, l-r-g.com 2, aquilosports.com 1.
- Stores waiting for or given retakes: none.
- Type corrections: collection-grid to usp-bar 1, featured-collection to testimonials 1, header-navigation to collection-grid 1, size-guide to usp-bar 1, usp-bar to size-guide 1.

## Runs

| When | Decisions read | Model | Cost |
| --- | --- | --- | --- |
| 2026-12-01 09:17 | 21 | claude-sonnet-5-5 | $0.10 |
