# SectionaryBot (copy for the /bot page)

**Who we are.** SectionaryBot is the crawler behind Blimp, a reference
library of real website and online-store designs, built by Blackbird.

**What it does.** It visits public pages of online stores the way a browser
does and takes screenshots of those pages, plus short silent screen
recordings of the sections that move (slideshows, videos, scrolling text), so
designers can study how stores are built. It captures a few pages per store (home,
one or two collections, one or two products, and a page where a new A/B test
runs) at desktop and phone width, no
more than one page per second. A capture loads each page once at each
width, apart from the A/B test visits below. We may capture a store again
later, to keep the library current. We may also check a store's public home page
weekly to track changes in its content and design. If a check fails, we may
retry it. It identifies itself in every request as
`SectionaryBot/<version>` with a link to this page.

When our staff find a store's pages too few, it may take up to ten more in one
visit: collections, products, and pages such as a campaign or the brand's
story. It finds them from the store's own links and its sitemap, which it reads
in at most three requests. Before it captures one, it reads that page once as
plain HTML, at most twenty pages a visit, to see what kind of page it is and,
where the page says, which template it is built on, so it does not capture two
collections or two products built on the same one.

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
When a test runs on chosen products, which the tool names by number only, it
also reads the store's public product list to find those products' pages: at
most two more requests. Nothing is run, clicked or typed, so it never joins or skews a test. When it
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
order, never enters any details, never captures account, checkout or search pages, and never copies your code, images or files. Recordings
are made by our own browser as it shows the page; your video files are never
downloaded. What we store is our own screenshots and short screen
recordings, the text the page shows (so a section can be found by its words),
and public facts about the page (its address, title and description, the platform it runs
on, the apps it loads, the A/B tests it runs) and, for our staff only, the
testing tool's configuration those tests are read from, with any keys or tokens
removed.

It is not looking for people, but a public page can show some, such as
reviewers. In the review, testimonial and customer gallery sections it
recognises, it blurs names, faces and social handles before it takes a picture,
and we keep a short note on the layout instead of the section's text. The blur
can miss some, and a review's words can still be read in the picture. More in
our privacy policy (/privacy).

**It respects robots.txt.** Add this to yours and it will stop:

```
User-agent: SectionaryBot
Disallow: /
```

**Opt out or ask for removal.** Use the form on this page, or send the store
address to [the contact address, NEXT_PUBLIC_CONTACT_EMAIL; while it is not set,
only "Use this form."]. The moment a
request arrives, the store is hidden from Blimp and our crawler stops visiting
it, before anyone has looked at it.

We then check the request is yours: an email address at the store's own domain,
which you confirm with the link we send, or a line we give you added to the
store's robots.txt. Within 48 hours, once we know it's yours, we delete the
store's screenshots, recordings, stored text, A/B test records and everything
else we hold about it, and tell you when it's done. We keep only
its address on our block list, so we never capture it again, and your request
as our record.

If we can't tell a request is genuine within 14 days, we close it and show the
store again. Search engines and social sites may keep their own copies of
pictures for a while, which we can't remove, and our database backups keep a
copy until they expire. You can also ask us only to stop recording a store's
A/B tests.

[Form: store address, your email, the whole store or A/B tests only, other
domains of the same brand (optional), anything we should know (optional).]

**Attribution.** Every screenshot and recording in Blimp names the store and
links to the page it came from.
