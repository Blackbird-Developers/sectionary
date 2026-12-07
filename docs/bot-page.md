# SectionaryBot (copy for the /bot page)

**Who we are.** SectionaryBot is the crawler behind Blimp, a reference
library of real website and online-store designs, built by Blackbird.

**What it does.** It visits public pages of online stores the way a browser
does, once, and takes screenshots of those pages, plus short silent screen
recordings of the sections that move (slideshows, videos, scrolling text), so
designers can study how stores are built. It captures at most a handful of pages per store (home,
one or two collections, one or two products, and a page where a new A/B test
runs) at desktop and phone width, no
more than one page per second, and identifies itself in every request as
`SectionaryBot/<version>` with a link to this page.

To show how a page behaves, it may scroll, open the navigation menu, move a
slideshow or a product's photos to the next one, select a product option, open
a size guide, a product preview, a question in a list of questions or a
collection's filters, rest the pointer on a product, press play on a video, and
take a screenshot or a short recording of the result. It never applies a
filter. Anything it opens, it closes again, and any video it starts, it pauses
again.
On stores whose robots.txt allows it, it also adds one product to a cart to
photograph the cart, then empties the cart again. While it does this it blocks
the store's analytics and ad tracking, so it is not counted as a shopper. It
never types into a field, and the only form it sends is a product's add to cart.

Once a day at most, it also checks whether a store is running A/B tests. It
reads the home page and, if that page loads a testing tool it can read (today
Intelligems only), the tool's public configuration file: two requests, with
nothing run, pressed or typed, so the check never takes part in a test or skews
its results. From that file it records which tests are running, on which pages,
for which visitors, and what each version changes. When a page it captures
already holds every version of a test, it shows each version in its own
browser, takes a screenshot of each and puts the page back: no extra request,
nothing pressed, and the testing tool is not run again. So that a new test is
not missed, when the check finds one it can show this way and has no
screenshots of yet, it captures a page the test runs on once, as on any visit
(two pages per store a day at most), and does not come back for that test once
it has them. On every page it
captures, it blocks the testing tool's reports of the visit (today Intelligems'
only), so it is not counted as a visitor in the store's tests.

**What it does not do.** It never signs in, never goes to checkout or places an
order, never enters any details, never captures account, checkout or search pages, never
collects personal data, and never copies your code, images or files. Recordings
are made by our own browser as it shows the page; your video files are never
downloaded. The only things stored are our own screenshots and short screen
recordings, plus public facts about the page (its address, the platform it runs
on, the apps it loads, the A/B tests it runs) and, for our staff only, the
testing tool's configuration those tests are read from, with any keys or tokens
removed.

**It respects robots.txt.** Add this to yours and it will stop:

```
User-agent: SectionaryBot
Disallow: /
```

**Opt out or ask for removal.** Send the store address to [contact address,
set when the domain is bought] or use the form on this page. We add the store
to a block list our crawler checks before every run and remove its screenshots,
recordings and A/B test records within 48 hours.

**Attribution.** Every screenshot and recording in Blimp names the store and
links to the page it came from.
