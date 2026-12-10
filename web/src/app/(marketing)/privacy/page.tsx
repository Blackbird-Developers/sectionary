import type { Metadata } from "next";
import Link from "next/link";
import { Contact, LegalPage, type LegalSection } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Blimp collects, why, who helps us run it, and how to have it deleted.",
  alternates: { canonical: "/privacy" },
};

// Plain-language draft, written from what the code does on 9 December 2026:
// the waitlist (welcome/actions.ts), accounts and sessions (server/auth.ts,
// accounts.ts), two-step sign-in, API keys, boards, follows, the Free plan's
// view count (server/views.ts), rate limits, Paddle (server/paddle.ts), briefs
// (server/brief.ts, Anthropic) and search (server/search.ts, Voyage). No
// analytics. Goes past the lawyer before public launch (SEC-30). If the app
// starts collecting anything new, or sends data to a new provider, this page
// changes in the same pull request.
const sections: LegalSection[] = [
  {
    id: "short",
    title: "The short version",
    body: (
      <ul>
        <li>We keep what an account needs: your email, how you sign in, your plan, and what you save.</li>
        <li>We count which blocks you open, to apply the Free plan&apos;s daily limit and to learn which designs are useful.</li>
        <li>We don&apos;t sell your data, share it for advertising or add you to other lists.</li>
        <li>There are no analytics, ad pixels or tracking cookies on Blimp.</li>
        <li>
          Delete your account yourself on your account page, or write to <Contact subject="Privacy" /> and we&apos;ll show
          you what we hold or delete it.
        </li>
      </ul>
    ),
  },
  {
    id: "collect",
    title: "What we collect",
    body: (
      <>
        <p>
          <strong>When you join the waitlist:</strong> your email address, the time you joined, which form you used,
          the page that sent you to us, and your browser&apos;s user agent (the line that names your browser and
          system). The last two tell us which links bring people in and help us spot automated sign-ups.
        </p>
        <p>
          <strong>When you make an account:</strong> your email address. If you sign in with Google or GitHub, also
          the name and profile photo they send us. If you answer the two questions we ask once (what you do, and what
          you want to see), we keep your answers.
        </p>
        <p>
          <strong>To keep you signed in:</strong> a record of each session: when it started, when it was last used,
          when it ends and your browser&apos;s user agent. We store a fingerprint of the session token, not the token
          itself. If you turn on two-step sign-in, we keep its secret in encrypted form and fingerprints of your
          recovery codes.
        </p>
        <p>
          <strong>When you use the library:</strong> the boards you make and what you save to them, the stores you
          follow, and which blocks you open on which day. If you create an API key, we keep its name, a fingerprint of
          the key and when it was last used.
        </p>
        <p>
          <strong>When you pay:</strong> Paddle takes the payment and is the seller, so we never see your card. Paddle
          tells us your plan, its status, the number of seats and its renewal or end date, with its own customer and
          subscription numbers, and we keep the notices it sends us about your subscription.
        </p>
        <p>
          <strong>When you browse:</strong> our hosting providers keep short-lived server logs, including IP
          addresses, to keep the site running and secure. To stop abuse of sign-in and of AI features we also count
          requests against a scrambled form of your email or IP address, and delete those counts after a day. We
          don&apos;t build profiles from any of this.
        </p>
      </>
    ),
  },
  {
    id: "browser",
    title: "Cookies and your browser",
    body: (
      <>
        <p>
          Blimp sets one cookie to keep you signed in, for 30 days, renewed while you use it, and a few short-lived
          ones while you are signing in. None of them tracks you across sites, and none is used for advertising.
        </p>
        <p>
          Your light or dark theme and a few display choices are saved in your browser&apos;s local storage and never
          leave your device. Paddle&apos;s checkout runs on the account page and may set its own cookies when you
          pay.
        </p>
      </>
    ),
  },
  {
    id: "use",
    title: "How we use it",
    body: (
      <ul>
        <li>To sign you in, keep your account secure and give you what your plan includes.</li>
        <li>To keep your boards, follows and alerts, and to apply the Free plan&apos;s daily limit.</li>
        <li>To learn which designs people open, so we can improve what the library shows.</li>
        <li>To email you sign-in codes, and to tell you about changes to your account or these terms.</li>
        <li>To email you once when your invite is ready, if you joined the waitlist, and to decide who is invited first.</li>
        <li>To keep the waitlist and sign-in free of spam and abuse.</li>
      </ul>
    ),
  },
  {
    id: "providers",
    title: "Who helps us run Blimp",
    body: (
      <>
        <p>We use a small number of providers. Each handles only what its job needs:</p>
        <ul>
          <li>
            <strong>Vercel</strong> and <strong>Amazon Web Services</strong> host the site, its server logs and the
            library&apos;s images.
          </li>
          <li>
            <strong>Supabase</strong> hosts the database and runs sign-in. It sends our sign-in emails through Amazon
            Web Services.
          </li>
          <li>
            <strong>Google</strong> or <strong>GitHub</strong>, only if you choose to sign in with them.
          </li>
          <li>
            <strong>Paddle</strong> takes payments, as the seller, and handles invoices and tax.
          </li>
          <li>
            <strong>Anthropic</strong> writes the design brief when you ask for one. We send it the block&apos;s
            screenshot and details, and nothing about you.
          </li>
          <li>
            <strong>Voyage AI</strong> helps search understand what you mean. We send it the words you search for, and
            nothing else about you.
          </li>
        </ul>
        <p>Some of these providers process data outside the European Union.</p>
      </>
    ),
  },
  {
    id: "keep",
    title: "How long we keep it",
    body: (
      <ul>
        <li>Your account, and what you saved in it, stays until you delete it. Deleting it removes them straight away.</li>
        <li>A session ends 30 days after you last used it, or at once when you sign out.</li>
        <li>
          Your waitlist entry stays until you have an account or ask us to remove it. If Blimp never opens to you, we
          delete the waitlist when the beta ends.
        </li>
        <li>Paddle keeps payment and invoice records for as long as the law requires of it.</li>
      </ul>
    ),
  },
  {
    id: "rights",
    title: "Your choices",
    body: (
      <>
        <p>
          You can delete your account and its data yourself at any time, under Delete account on your account page.
          You can also ask to see the data we hold about you, correct it, or have it deleted for you, at no cost. Write
          to <Contact subject="Privacy request" /> from the address you signed up with and we&apos;ll answer within 30
          days, usually much sooner.
        </p>
        <p>
          On the account page you can also sign out everywhere, turn two-step sign-in on or off, and revoke API keys
          yourself. If you are unhappy with how we handle your data, you can complain to your data protection
          authority.
        </p>
      </>
    ),
  },
  {
    id: "stores",
    title: "The stores in the library",
    body: (
      <>
        <p>
          Our crawler captures public store pages only. It never signs in and never captures account, checkout or
          search pages. Store owners can opt out or ask for removal on the <Link href="/bot">SectionaryBot page</Link>.
        </p>
        <p>
          A public store page can still show people who aren&apos;t the store: reviewers, customers in photo galleries,
          embedded social posts. We keep the layout, not the people. In reviews, testimonials and customer galleries we
          blur names, faces and social handles in the screenshots we take, and we don&apos;t store what reviewers wrote,
          only a short note on how the section is built. Older pictures are blurred when their page is captured again.
        </p>
        <p>
          If you can see yourself in Blimp and want to be removed, write to <Contact subject="I appear in a block" /> with
          the page or block and we&apos;ll hide it, then blur or remove it.
        </p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes",
    body: (
      <p>
        If this policy changes, we&apos;ll update the date at the top. If a change affects how we use data you&apos;ve
        already given us, we&apos;ll email you first.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      eyebrow="Privacy"
      title="What we collect, and why."
      lede={
        <p>
          Blimp is built by Blackbird. This page covers the site, the waitlist and your account, in plain
          words.
        </p>
      }
      current="/privacy"
      sections={sections}
    />
  );
}
