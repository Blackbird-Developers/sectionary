import type { Metadata } from "next";
import Link from "next/link";
import { Check, X } from "lucide-react";
import { Contact, LegalPage, type LegalSection } from "@/components/legal-page";
import { CopyButton } from "@/components/copy-button";
import { RemovalForm } from "@/components/removal-form";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "SectionaryBot",
  description:
    "SectionaryBot is the crawler behind Blimp. What it captures, what it never touches, and how to stop it with one line of robots.txt.",
  alternates: { canonical: "/bot" },
};

// Copy from docs/bot-page.md. Change it there first, then here, so the page
// the crawler links to keeps matching what src/polite.ts actually does.
const ROBOTS = "User-agent: SectionaryBot\nDisallow: /";

const DOES = [
  "Visits public pages the way a browser does, and may capture a store again later",
  "May check a store's public home page weekly to track changes in its content and design, and retry a check that fails",
  "A few pages per store: home, a collection or two, a product or two, and a page where a new A/B test runs; up to ten more when our staff ask for them",
  "Desktop and phone width, one page per second at most",
  "Names itself in every request as SectionaryBot/<version>",
  "Records short silent clips of sections that move, never downloading your videos",
  "May scroll, open the menu, a size guide, a question or the filters, move a slideshow, pick a product option, rest the pointer on a product, press play on a video, and record how the page reacts",
  "Where robots.txt allows it, adds one product to a cart, photographs it and empties it again",
  "Once a day at most, reads the home page and the A/B testing tool it loads (two requests, plus robots.txt) to record which tests are running; when a test runs on chosen products, also the store's public product list (at most two more) to find those products' pages",
  "Captures a page where a new A/B test runs once, to picture each version, and does not come back for that test",
  "For a test only the testing tool can show, opens that page once per version with the tool's preview link, at most eight times per store a day; the tool marks these visits as a preview, so the store's results leave them out",
  "For a test that sends visitors to another page, template or theme, may open each version's page by its own address with the testing tool turned off, within the same eight visits",
  "Blocks a testing tool's reports of every visit (today Intelligems' only), so it is not counted in a store's A/B tests",
];

const NEVER = [
  "Signs in, goes to checkout or places an order",
  "Captures account, checkout or search pages",
  "Copies your code, images or files",
  "Types into a field",
];

export default function BotPage() {
  const sections: LegalSection[] = [
    {
      id: "who",
      title: "Who we are",
      body: (
        <p>
          SectionaryBot is the crawler behind Blimp, a reference library of real website and online-store designs,
          built by Blackbird.
        </p>
      ),
    },
    {
      id: "what",
      title: "What it does",
      body: (
        <>
          <p>
            It visits public pages of online stores the way a browser does and takes screenshots of those pages,
            plus short silent screen recordings of the sections that move (slideshows, videos, scrolling text), so
            designers can study how stores are built.
          </p>
          <p>
            It captures a few pages per store (home, one or two collections, one or two products, and a page where a new
            A/B test runs) at desktop and phone width, no more than one page per second. A capture loads each
            page once at each width, apart from the A/B test visits below. We may capture a store again later, to keep the
            library current. We may also check a store&rsquo;s public home page weekly to track changes in its content
            and design. If a check fails, we may retry it. It identifies itself in every request as{" "}
            <code>SectionaryBot/&lt;version&gt;</code> with a link to this page.
          </p>
          <p>
            When our staff find a store&rsquo;s pages too few, it may take up to ten more in one visit: collections,
            products, and pages such as a campaign or the brand&rsquo;s story. It finds them from the store&rsquo;s own
            links and its sitemap, which it reads in at most three requests. Before it captures one, it reads that page
            once as plain HTML, at most twenty pages a visit, to see what kind of page it is and, where the page says,
            which template it is built on, so it does not capture two collections or two products built on the same one.
          </p>
          <p>
            To show how a page behaves, it may scroll, open the navigation menu, move a slideshow or a product&rsquo;s photos to the next one, select a product option, open a size guide, a product preview, a question in a list of questions or a collection&rsquo;s filters, rest the pointer on a product, press play on a video, and take a screenshot or a short recording of the result. It never applies a filter. Anything it opens, it closes again, and any video it starts, it pauses again. On stores whose robots.txt allows it, it also adds one product to a cart to photograph the cart, then empties the cart again. While it does this it blocks the store&rsquo;s analytics and ad tracking, so it is not counted as a shopper. It never types into a field, and the only form it sends is a product&rsquo;s add to cart.
          </p>
          <p>
            Once a day at most, it also checks whether a store runs A/B tests: it reads the home page and, if that page
            loads a testing tool we can read (today Intelligems only), that tool&rsquo;s public configuration file: two
            requests, plus robots.txt. When a test runs on chosen products, which the tool names by number only, it also
            reads the store&rsquo;s public product list to find those products&rsquo; pages: at most two more requests.
            Nothing is run, clicked or typed, so it never joins or skews a test. When it finds a new test, it may capture a page that test runs on, at most two pages per store a day, and does not return
            for that test once it has pictures. For a test whose versions only the testing tool can show, it may then
            open that same page once per version with the tool&rsquo;s own preview link, at most eight such visits per
            store a day. The tool marks these visits as a preview, so the store&rsquo;s test results leave them out. It
            never does this for a test of prices, shipping or offers, or for a test meant only for visitors from some
            countries. For a test that sends visitors to another page, or shows them another template or theme, it may
            open each version&rsquo;s page by its own address, with the testing tool turned off, within the same eight
            visits. On every page it opens, it blocks that tool&rsquo;s tracking, so it is not counted as a visitor.
          </p>
        </>
      ),
    },
    {
      id: "not",
      title: "What it does not do",
      body: (
        <>
          <p>
            It never signs in, never goes to checkout or places an order, never enters any details, never captures account,
            checkout or search pages, and never copies your code, images or files. Recordings are made
            by our own browser as it shows the page; your video files are never downloaded. What we store is our own
            screenshots and short screen recordings, the text the page shows (so a section can be found by its words),
            and public facts about the page (its address, title and description, the platform it runs on, the apps it
            loads, the A/B tests it runs) and, for our staff only, the testing tool&rsquo;s
            configuration those tests are read from, with any keys or tokens removed.
          </p>
          <p>
            It is not looking for people, but a public page can show some, such as reviewers. In the review, testimonial and
            customer gallery sections it recognises, it blurs names, faces and social handles before it takes a picture, and
            we keep a short note on the layout instead of the section&rsquo;s text. The blur can miss some, and a
            review&rsquo;s words can still be read in the picture. More in our <Link href="/privacy">privacy policy</Link>.
          </p>
        </>
      ),
    },
    {
      id: "robots",
      title: "It respects robots.txt",
      body: (
        <>
          <p>Add this to yours and it will stop:</p>
          <RobotsSnippet />
        </>
      ),
    },
    {
      id: "removal",
      title: "Opt out or ask for removal",
      body: (
        <>
          <p>
            {CONTACT_EMAIL ? <>Use this form, or send the store address to <Contact subject="Removal request" />.</> : "Use this form."}{" "}
            The moment a request
            arrives, the store is hidden from Blimp and our crawler stops visiting it, before anyone has looked at it.
          </p>
          <p>
            We then check the request is yours: an email address at the store&apos;s own domain, which you confirm with
            the link we send, or a line we give you added to the store&apos;s robots.txt. Within 48 hours, once we know
            it&apos;s yours, we delete the store&apos;s screenshots, recordings, stored text, A/B test records and everything
            else we hold about it, and tell you when it&apos;s done. We keep only its address on our block list, so we never
            capture it again, and your request as our record.
          </p>
          <p>
            If we can&apos;t tell a request is genuine within 14 days, we close it and show the store again. Search engines
            and social sites may keep their own copies of pictures for a while, which we can&apos;t remove, and our database
            backups keep a copy until they expire. You can also ask us only to stop recording a store&apos;s A/B tests.
          </p>
          <RemovalForm className="not-prose mt-2" />
        </>
      ),
    },
    {
      id: "attribution",
      title: "Attribution",
      body: <p>Every screenshot and recording in Blimp names the store and links to the page it came from.</p>,
    },
  ];

  return (
    <LegalPage
      eyebrow="For store owners"
      title="SectionaryBot, the crawler behind Blimp."
      lede={
        <p>
          If you found <code className="rounded-sm bg-muted px-1 font-mono text-[0.88em]">SectionaryBot</code> in your
          logs, this is what it was doing and how to turn it off.
        </p>
      }
      current="/bot"
      aside={<AtAGlance />}
      sections={sections}
    />
  );
}

/** The two things a store owner wants: what it does, and how to stop it. */
function AtAGlance() {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
      <div className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2">
        <FactList title="It does" items={DOES} icon="yes" />
        <FactList title="It never" items={NEVER} icon="no" />
      </div>
      <div className="flex flex-col rounded-xl border bg-card p-5">
        <p className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">Stop it in one step</p>
        <p className="mt-2 text-[15px] leading-relaxed text-pretty">
          Add this to your <code className="rounded-sm bg-muted px-1 font-mono text-[0.88em]">robots.txt</code>. It
          is read again at the start of every run.
        </p>
        <RobotsSnippet className="mt-4" />
      </div>
    </div>
  );
}

function FactList({ title, items, icon }: { title: string; items: string[]; icon: "yes" | "no" }) {
  const Icon = icon === "yes" ? Check : X;
  return (
    <div className="bg-card p-5">
      <p className="font-heading text-[17px] font-semibold">{title}</p>
      <ul className="mt-3 space-y-2.5">
        {items.map((t) => (
          <li key={t} className="flex gap-2.5 text-[14px] leading-snug text-muted-foreground">
            <Icon aria-hidden className={icon === "yes" ? "mt-0.5 size-4 shrink-0 text-link" : "mt-0.5 size-4 shrink-0"} />
            <span className="text-pretty">{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RobotsSnippet({ className }: { className?: string }) {
  return (
    <div className={`overflow-hidden rounded-lg border bg-background dark:border-input ${className ?? ""}`}>
      <div className="flex items-center justify-between border-b py-1 pr-1 pl-3 dark:border-input">
        <span className="font-mono text-[11px] text-muted-foreground">robots.txt</span>
        <CopyButton text={ROBOTS} />
      </div>
      <pre className="overflow-x-auto px-3 py-3 font-mono text-[13px] leading-relaxed">
        <code>
          <span className="text-link">User-agent:</span> SectionaryBot
          {"\n"}
          <span className="text-link">Disallow:</span> /
        </code>
      </pre>
    </div>
  );
}
