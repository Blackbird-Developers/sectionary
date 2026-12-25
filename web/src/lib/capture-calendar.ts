// The calendar the time machine picks its two dates from (components/capture-date-picker.tsx): which days of a
// month have a capture of the page, and which month to show. Days are the viewer's own calendar days, as the dates
// printed beside the screenshots are (toLocaleDateString), so a capture is marked on the day its date reads.

export type CalendarDay = {
  /** Local year, month (0 to 11) and day of the month. */
  y: number;
  m: number;
  d: number;
  /** `y-m-d`, the key captures are grouped under. */
  key: string;
  /** False for the days of the months before and after that fill the first and last week. */
  inMonth: boolean;
};

export const dayKey = (y: number, m: number, d: number) => `${y}-${m}-${d}`;

/** The key of the local calendar day an ISO time falls on. */
export function dayKeyOf(iso: string): string {
  const t = new Date(iso);
  return dayKey(t.getFullYear(), t.getMonth(), t.getDate());
}

/** A month as whole weeks, Monday first: the days around it fill the first and last week. */
export function monthWeeks(year: number, month: number): CalendarDay[][] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7; // Monday is 0
  const days = new Date(year, month + 1, 0).getDate();
  const weeks: CalendarDay[][] = [];
  for (let at = 1 - lead; at <= days; at += 7) {
    weeks.push(
      Array.from({ length: 7 }, (_, i) => {
        const t = new Date(year, month, at + i);
        const [y, m, d] = [t.getFullYear(), t.getMonth(), t.getDate()];
        return { y, m, d, key: dayKey(y, m, d), inMonth: m === month && y === year };
      }),
    );
  }
  return weeks;
}

/**
 * Captures by the day they were taken: for each day, the places of its captures in the list given, in that order
 * (the time machine's list is newest first, so a day's first entry is its latest capture).
 */
export function capturesByDay(captures: readonly { capturedAt: string }[]): Map<string, number[]> {
  const days = new Map<string, number[]>();
  captures.forEach((c, i) => {
    const key = dayKeyOf(c.capturedAt);
    days.set(key, [...(days.get(key) ?? []), i]);
  });
  return days;
}

/** A month as one number, so months compare and step across years. */
export const monthNumber = (year: number, month: number) => year * 12 + month;
export const monthOf = (iso: string) => {
  const t = new Date(iso);
  return monthNumber(t.getFullYear(), t.getMonth());
};

/**
 * The nearest month with a capture before (`step` -1) or after (+1) the month shown, or null when there is none:
 * the arrows skip the months with nothing to pick.
 */
export function nextCaptureMonth(captures: readonly { capturedAt: string }[], shown: number, step: -1 | 1): number | null {
  const months = captures.map((c) => monthOf(c.capturedAt)).filter((m) => (step < 0 ? m < shown : m > shown));
  if (!months.length) return null;
  return step < 0 ? Math.max(...months) : Math.min(...months);
}
