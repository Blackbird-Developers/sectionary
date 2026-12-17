// How much of a page "Copy as brief" sends (components/page-info.tsx) and the server reads (app/api/brief/route.ts).

/** The most sections a page brief reads. */
export const PAGE_BRIEF_MAX_BLOCKS = 40;
/** The most of their screenshots Claude sees: the first ones, in page order. */
export const PAGE_BRIEF_MAX_SHOTS = 8;
