/**
 * Facts the public pages quote (SEC-29). One place, so Terms, Privacy and
 * /bot never disagree.
 */

/** Where people write for removals, privacy and everything else. A deploy stops
 * without it (.github/workflows/deploy-aws.yml); a local build without it points
 * at the removal form on /bot instead. */
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL || null;

/** Bump when the wording of Terms, Privacy or /bot changes. */
export const LEGAL_UPDATED = "2026-12-10";

export const LEGAL_PAGES = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/bot", label: "SectionaryBot" },
] as const;
