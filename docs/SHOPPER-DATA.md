# Brief: shoppers' personal data in captures

**For:** the crawler, platform and web team, and the lawyer
**Date:** 9 December 2026
**Repo state checked:** `Blackbird-Developers/sectionary`, `main` at `d23c3f5`

## The problem

Blimp captures public store pages. Those pages show people who are not the store and not our users: reviewers with names and photos, customers in "as worn by" galleries, embedded social posts, founders and staff. Their data ends up in our screenshots, our recordings and our database.

Until 9 December the privacy policy said the crawler "doesn't collect shoppers' personal data". That was not accurate. The policy now says a public page can show some, and gives a way to ask for removal. This brief is about making that true in practice and reducing how much we hold.

Under EU and UK law a name beside a review is personal data, a face is personal data, and "it was already public" does not remove the duties. Reviews can also reveal sensitive things: health, skin conditions, pregnancy, body size, religion.

## What I found in the code

| Where | What is held | Who can see it |
|---|---|---|
| Screenshots and recordings (S3) | Whatever the page showed: names, photos, faces, handles | Every user; images are public addresses on the CDN |
| `blocks.text`, `blocks.headline` | The section's text, reviewer names and review bodies included | First 400 characters go out in the blocks API; text also reaches MCP answers |
| `blocks.ai_description`, `blocks.embedding` | An AI summary of the section and its search vector | Search and API |
| Outside services | Screenshot and block details go to Anthropic for tagging and briefs | Anthropic, under its terms |
| Staff AI training snapshots | Built from captures and review decisions | Staff; S3 |

- **No filtering exists.** I searched the crawler, importer and web server for any redaction, blurring or personal-data handling and found none.
- **The risk is concentrated.** The taxonomy already has three block types that carry most of it: `product-reviews`, `social-proof` and `ugc-gallery`. Founder and team sections are a fourth, smaller group.
- **No route for a person to ask.** Removal exists for stores (see the store removal brief), not for an individual who appears in one block.

I did not look at real captures to measure how many blocks contain names or faces. That count is the first ticket.

## What to do, in order of value

### 1. Measure first

Count blocks by type for the three risky types, and sample 100 of each by eye: how many show a full name, a face, a handle, a sensitive detail. Without this the rest is guesswork.

### 2. Stop storing the text we do not need

For `product-reviews`, `social-proof` and `ugc-gallery` blocks:

- do not store the body text in `blocks.text`; keep a short structural note instead ("12 reviews, star rating, photo reviews, verified badges");
- keep the headline only when it is the store's own words;
- make sure the AI description is told to describe the layout and never quote a reviewer or name a person;
- regenerate descriptions and vectors for existing blocks of these types.

Designers study how a review section is built, not what a given customer wrote. This removes most of the searchable personal data at no cost to the product.

### 3. Keep people out of answers to machines

Stored text for these types should not reach the blocks API, the MCP answers or the brief prompt. With step 2 done there is nothing to send; add a test so it stays that way.

### 4. Decide on images

The screenshot still shows names and faces. Three options:

| Option | Effect | Cost |
|---|---|---|
| A. Leave images as they are, rely on removal on request | No engineering; weakest position | None |
| B. Blur faces and reviewer names in the three risky block types | Strong reduction; the layout stays readable | Detection step in the importer; some misses and false hits; a staff check |
| C. Do not show these block types at all | Removes the risk | Loses a section type designers want |

Recommendation: B for new captures, with A plus fast removal as the fallback for anything missed. Pilot on 200 blocks and have staff score the result before turning it on. Keep the original only as long as the blur needs it, then delete it.

Children are a special case. If the sample finds identifiable children in galleries, treat those blocks under option C.

### 5. A route for individuals

- One line on the privacy page already invites a request. Add a "Report this block" link on the block view with a reason "I appear in this".
- A report hides the block at once, the same hide-first rule as store removal.
- Staff then remove or blur it within the same 48 hours.
- Reuse the store removal queue rather than building a second one.

### 6. Write down why we may hold it at all

The lawyer needs to settle the legal basis. The likely one is legitimate interest: design reference, minimal data, people not the subject. That basis needs a short written balancing test, and it is much stronger after steps 2 to 5 than before. Also for the lawyer:

- whether a notice to the people shown is required or disproportionate;
- how long captures are kept;
- sending screenshots that contain personal data to Anthropic, and what its terms say about retention and training;
- whether the policy must name a representative in the EU or UK.

## Tickets

Sizes are rough guesses (S: about a day, M: a few days, L: a week or more).

| ID | Lane | Ticket | Size | Depends on |
|---|---|---|---|---|
| PD-01 | Platform | Count and sample the three risky block types; report the share with names, faces, handles, sensitive detail, children | S | |
| PD-02 | Platform | Importer: no body text for the risky types; a structural note instead | S | |
| PD-03 | Platform | AI description prompt: layout only, no quotes, no names; regenerate for existing blocks of these types and re-embed | M | PD-02 |
| PD-04 | Platform | Backfill: clear stored text on existing blocks of these types | S | PD-02 |
| PD-05 | Web | Test that the API, MCP and brief never carry text for these types | S | PD-02 |
| PD-06 | Platform | Blur pilot on 200 blocks: faces and reviewer names; staff score the result | M | PD-01, question 1 |
| PD-07 | Platform | Blur in the importer for new captures, if the pilot passes; originals deleted after | L | PD-06 |
| PD-08 | Web | "Report this block" with hide-first, into the removal queue | M | Store removal brief RM-03, RM-07 |
| PD-09 | Owner | Legal basis note, retention period and the Anthropic terms check, with the lawyer | S | PD-01 |
| PD-10 | Web | Privacy page updated to describe what was built | S | PD-04, PD-08 |

PD-02 to PD-05 need no decision and can start now.

## Done means

- A search of `blocks.text` for the three risky types returns structural notes only.
- No API, MCP or brief answer for those types contains a reviewer's words or name.
- AI descriptions for those types contain no quoted review text; checked on a sample of 100.
- A reported block disappears from every screen within a minute.
- The measured share of blocks showing a readable name or face is known, before and after any blur.
- The privacy page matches what the code does.

## Risks

- **Blur misses.** No detector is perfect. That is why removal on request stays in place.
- **Blur harms the product.** A review section with smeared patches may be less useful. The pilot is there to find out before committing.
- **Other block types.** Names and faces also appear in hero images, press quotes and founder stories. This brief covers the bulk, not all of it.
- **Old copies.** Changed images need the CDN cleared, and backups keep old rows until they expire.

## Open questions for the owner

1. **Images: A, B or C?** Recommendation: B after a pilot.
2. **Founder and team sections:** treat as the store's own publicity and leave, or include in the blur? Recommendation: leave; they chose to be the brand's face.
3. **Children in galleries:** hide those blocks outright? Recommendation: yes.
4. **Should the A/B pictures follow the same rules?** They capture the same pages. Recommendation: yes.

## What was built (9 December 2026, branch `leke`)

| Ticket | State | Where |
|---|---|---|
| PD-01 | Tool ready, not run on the live database: `npm run scrub-people` (dry run) counts the three types and the share with names, handles, sensitive words, verified badges and photos; `--sample FILE` writes 100 random blocks per type for the eye sample (faces, children) | `platform/src/scrub-people.ts` |
| PD-02 | Done. The importer stores a layout note ("Section layout: reviews. rated 4.8 out of 5; 1,204 reviews in total; ...") for blocks found by section name or the rule tagger; the AI and rule taggers do the same when they give a block one of these types; migration 0039 is the safety net for every other path | `web/src/lib/people-data.ts`, `platform/src/people-scrub.ts`, `import.ts`, `tagger-store.ts`, `rule-tagger.ts`, `drizzle/0039_people_text.sql` |
| PD-03 | Done in code. The tagger prompt says layout only, no quotes, no names; quotes and handles are taken out of these types' descriptions whatever the model wrote. Existing blocks are re-described on the next `npm run tag-blocks -- run` after the backfill (their input hash changes); `PROMPT_VERSION` is not bumped, so the rest of the library is not re-tagged | `platform/src/taxonomy.ts` |
| PD-04 | Tool ready, not run: `npm run scrub-people -- --write`, then `tag-blocks run`, then `embed` | `platform/src/scrub-people.ts` |
| PD-05 | Done. The blocks API, block detail, boards and search (toBlock), the MCP (toMcpBlock, flows), the brief and the A/B tests readers send only the note and the store's own heading for these types, whatever the row holds. A test reads the server's source so a new reader that skips the rules fails | `web/src/server/people-data.test.ts` |
| PD-06/07 | Built straight into the crawler, on by default (owner chose to start blurring): names, avatars, handles, review photos, customer gallery pictures and embedded posts are blurred in our browser before any screenshot, clip, moment or A/B version picture. `--no-blur-people` for checking only. Since 16 December it also goes inside widgets that keep their content in a shadow root, and takes customer photos from 20px up (40px before). The 200-block staff scoring pilot has not been run | `src/people-blur.ts`, `src/capture-page.ts` |
| PD-08 | Not built: depends on the store removal brief (RM-03, RM-07). The privacy page asks people to write in meanwhile | |
| PD-09 | Owner and lawyer | |
| PD-10 | Privacy page updated to say what the code does | `web/src/app/(marketing)/privacy/page.tsx` |

Decisions taken in the build: the brief's "social-proof" is a page role in our taxonomy, so the types are product-reviews, testimonials and ugc-gallery; founder and team sections are left alone (question 2); the review text in screenshots stays readable once the name and photo are blurred; A/B version pictures follow the same rules (question 4). Children (question 3) cannot be found automatically and need the eye sample.
