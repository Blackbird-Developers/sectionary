// The shopper questions a reviewed change can speak to (Competitor Watch). One list for both sides: staff choose from it
// when they approve a change, and every reviewed example carries one of the same labels, so the two match word for word
// (lib/watch-recommendations.ts compares them exactly).

export const WATCH_QUESTIONS: readonly string[] = [
  "How do I choose the right subscription for me?",
  "What if I need to skip a delivery?",
];

export const isWatchQuestion = (v: unknown): v is string => typeof v === "string" && WATCH_QUESTIONS.includes(v);

/** How long the sentence may be that says how a change speaks to its question. */
export const CONNECTION_LENGTH = { min: 3, max: 500 } as const;
