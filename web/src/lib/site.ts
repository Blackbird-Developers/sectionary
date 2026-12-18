/**
 * Facts the public pages quote (SEC-29). One place, so Terms, Privacy and
 * /bot never disagree.
 */

/** Where people write for removals, privacy and everything else. A deploy warns
 * without it (.github/workflows/deploy-aws.yml); the bot page then offers the
 * removal form alone, and the other pages say the address is coming. */
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || null;

/** Bump when the wording of Terms, Privacy or /bot changes. */
export const LEGAL_UPDATED = "2026-12-17";

export const LEGAL_PAGES = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/bot", label: "SectionaryBot" },
] as const;
