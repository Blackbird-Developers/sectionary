# SectionaryBot (copy for the /bot page)

**Who we are.** SectionaryBot is the crawler behind Blimp, a reference
library of real website and online-store designs, built by Blackbird.

**What it does.** It visits public pages of online stores the way a browser
does and takes screenshots of those pages, plus short silent screen
recordings of the sections that move (slideshows, videos, scrolling text), so
designers can study how stores are built. It captures at most a handful of pages per store (home,
one or two collections, one or two products, and a page where a new A/B test
runs) at desktop and phone width, no
more than one page per second. A capture loads each page once at each width; we may
capture a store again later, to keep the library current. It identifies itself in every request as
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

Once a day at most, it also checks whether a store runs A/B tests: it reads the
home page and, if that page loads a testing tool we can read (today Intelligems
only), that tool's public configuration file: two requests, plus robots.txt.
Nothing is run, clicked or typed, so it never joins or skews a test. When it
finds a new test, it may capture a page that test runs on, at most two pages
per store a day, and does not return for that test once it has pictures. For a
test whose versions only the testing tool can show, it may then open that same
page once per version with the tool's own preview link, at most eight such
visits per store a day. The tool marks these visits as a preview, so the
store's test results leave them out. It never does this for a test of prices,
shipping or offers, or for a test meant only for visitors from some countries.
For a test that sends visitors to another page, or shows them another template
or theme, it may open each version's page by its own address, with the testing
tool turned off, within the same eight visits. On every page it opens, it
blocks that tool's tracking, so it is not counted as a visitor.

**What it does not do.** It never signs in, never goes to checkout or places an
order, never enters any details, never captures account, checkout or search pages, never
collects personal data, and never copies your code, images or files. Recordings
are made by our own browser as it shows the page; your video files are never
downloaded. What we store is our own screenshots and short screen
recordings, the text the page shows (so a section can be found by its words),
and public facts about the page (its address, title and description, the platform it runs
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
recordings, stored text and A/B test records within 48 hours.

**Attribution.** Every screenshot and recording in Blimp names the store and
links to the page it came from.
