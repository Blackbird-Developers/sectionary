import type { Metadata } from "next";
import Link from "next/link";
import { Award, Star } from "lucide-react";
import { DESIGN_STRENGTHS, DESIGN_TIERS } from "@/lib/design-rating";

export const metadata: Metadata = {
  title: "How we rate design",
  description: "What Blimp's Exceptional and Staff pick marks mean, who gives them, and why they are not for sale.",
};

// The page that explains the public marks (design quality ranking brief, DQ-11). Praise only: it
// names the two tiers anyone can see and says nothing about any store's lower tier.
const shown = DESIGN_TIERS.filter((t) => t.tier >= 3);

export default function DesignRatingsRoute() {
  return (
    <article className="mx-auto flex max-w-[44rem] flex-col gap-8 py-8 text-[15px] leading-relaxed">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-[12px] tracking-wider text-link uppercase">Design ratings</p>
        <h1 className="font-heading text-[32px] leading-tight font-extrabold tracking-[-0.03em] text-balance">How we rate design</h1>
        <p className="text-muted-foreground text-pretty">
          People on Blimp&apos;s team look at every captured store, desktop and phone, page by page, and rate its design. The
          rating decides what you see first: the stores we rate highest lead the wall, Sites, Flows and search, so the
          library opens on its best examples.
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-[18px] font-semibold">The two marks</h2>
        <div className="flex flex-col gap-3 rounded-xl border p-4">
          <p className="flex items-center gap-2 font-medium">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[12px] text-primary">
              <Award aria-hidden className="size-3.5" /> Exceptional
            </span>
            A store rated exceptional by Blimp&apos;s team
          </p>
          <p className="text-muted-foreground">
            A reference: you would show it to a client as the standard. Every page holds the same high standard, the cart
            included, and it is as good on a phone as on a desktop. About one store in twenty. Every store rated
            exceptional also goes to a second person for a second opinion.
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-xl border p-4">
          <p className="flex items-center gap-2 font-medium">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[12px] text-primary">
              <Star aria-hidden className="size-3.5 fill-current" /> Staff pick
            </span>
            One section the team picked as a standout
          </p>
          <p className="text-muted-foreground">
            A single block worth looking at closely, whatever the rest of its store is like.
          </p>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-[18px] font-semibold">What a rating means</h2>
        <ul className="flex flex-col gap-2">
          {shown.map((t) => (
            <li key={t.tier}>
              <span className="font-medium">{t.label}.</span> <span className="text-muted-foreground">{t.meaning}</span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">
          We only ever show praise. Every other store is simply listed, and a store we have not rated yet is never pushed
          to the back. You can filter Sites to stores rated strong and above.
        </p>
        <p className="text-muted-foreground">
          Raters also note what a store does best:{" "}
          {DESIGN_STRENGTHS.map((s) => s.label.toLowerCase()).join(", ")}.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-[18px] font-semibold">What it is not</h2>
        <p className="text-muted-foreground">
          It is our team&apos;s judgement of visual and interaction design, made from the screenshots we captured. It is
          taste, held in check by written guides, example stores for each tier and a second rater where people disagree.
          It does not measure speed, accessibility or how well a store sells. When a store is redesigned, we rate it again.
        </p>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
        <h2 className="text-[18px] font-semibold">Not for sale</h2>
        <p>
          No plan, partner or payment changes a rating. Stores cannot buy a mark, and nobody at Blimp is paid to give one.
          Every rating is recorded with the name of the person who made it.
        </p>
      </section>

      <p className="text-[13px] text-muted-foreground">
        A store that would like us to look again can say so through the contact on our{" "}
        <Link href="/bot" className="underline underline-offset-2 hover:text-foreground">
          crawler page
        </Link>
        .
      </p>
    </article>
  );
}
