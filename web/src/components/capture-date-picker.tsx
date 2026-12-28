"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { capturesByDay, dayKeyOf, monthNumber, monthOf, monthWeeks, nextCaptureMonth } from "@/lib/capture-calendar";

export type CaptureDate = {
  capturedAt: string;
  /** Said beside the date where it matters: "replaced", "not on page". */
  note?: string;
};

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const PANEL_WIDTH = 252;
const PANEL_HEIGHT = 330;

const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const longDateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const monthLabel = (month: number) => new Date(Math.floor(month / 12), month % 12, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

/**
 * Picks one capture of a page by its date, from a calendar: the days we have a capture of are marked and are the
 * only ones that can be picked, so the gaps between captures are plain to see. `captures` is the time machine's list,
 * newest first; `value` and `onChange` are places in it.
 *
 * The arrows in the header go to the nearest month with a capture, skipping the empty ones. A day with more than one
 * capture picks its latest, and lists their times under the calendar.
 *
 * Keyboard: Enter, Space or an arrow opens it; Left and Up go to the capture before, Right and Down to the one after,
 * Home and End to the first and the latest, Page Up and Page Down to the months around; Enter or Space picks, Escape
 * and Tab close. The panel is portalled and fixed under its button, into the open <dialog> when there is one, as
 * ui/select.tsx does and for the same reasons.
 */
export function CaptureDatePicker({
  label,
  captures,
  value,
  onChange,
  className,
}: {
  /** Accessible name, e.g. "Before". */
  label: string;
  captures: readonly CaptureDate[];
  value: number;
  onChange: (index: number) => void;
  className?: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ host: Element; left: number; top?: number; bottom?: number } | null>(null);
  const [cursor, setCursor] = useState(value);
  const selected = captures[value];
  const [shown, setShown] = useState(() => (selected ? monthOf(selected.capturedAt) : monthNumber(new Date().getFullYear(), new Date().getMonth())));

  const byDay = useMemo(() => capturesByDay(captures), [captures]);
  const weeks = useMemo(() => monthWeeks(Math.floor(shown / 12), shown % 12), [shown]);
  const earlier = nextCaptureMonth(captures, shown, -1);
  const later = nextCaptureMonth(captures, shown, 1);
  const at = captures[cursor];
  const sameDay = at ? (byDay.get(dayKeyOf(at.capturedAt)) ?? []) : [];

  function measure() {
    const el = trigger.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const below = window.innerHeight - box.bottom;
    const up = below < PANEL_HEIGHT && box.top > below;
    setPlace({
      host: el.closest("dialog") ?? document.body,
      left: Math.max(8, Math.min(box.left, window.innerWidth - 8 - PANEL_WIDTH)),
      ...(up ? { bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }),
    });
  }
  function moveTo(index: number) {
    const capture = captures[index];
    if (!capture) return;
    setCursor(index);
    setShown(monthOf(capture.capturedAt));
  }
  function show() {
    measure();
    moveTo(value);
    setOpen(true);
  }
  function hide(refocus = true) {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }
  function pick(index: number) {
    if (captures[index] && index !== value) onChange(index);
    hide();
  }
  /** The month's latest capture gets the cursor when the arrows change month. */
  function showMonth(month: number | null) {
    if (month == null) return;
    const index = captures.findIndex((c) => monthOf(c.capturedAt) === month);
    if (index >= 0) moveTo(index);
  }

  useLayoutEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open]);

  // Close on a press anywhere else; follow the button when the page or a panel scrolls, or the window resizes.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !panel.current?.contains(t)) hide(false);
    };
    const follow = () => measure();
    document.addEventListener("pointerdown", away);
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open]);

  function onTriggerKey(e: React.KeyboardEvent) {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      show();
    }
  }
  function onPanelKey(e: React.KeyboardEvent) {
    const last = captures.length - 1;
    // The list is newest first, so the capture before in time is the next place in it.
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") moveTo(Math.min(last, cursor + 1));
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") moveTo(Math.max(0, cursor - 1));
    else if (e.key === "Home") moveTo(last);
    else if (e.key === "End") moveTo(0);
    else if (e.key === "PageUp") showMonth(earlier);
    else if (e.key === "PageDown") showMonth(later);
    else if (e.key === "Enter" || e.key === " ") {
      // A press on one of the panel's own buttons is that button's.
      if (e.target !== panel.current) return;
      pick(cursor);
    } else if (e.key === "Escape") hide();
    else if (e.key === "Tab") return hide(false);
    else return;
    e.preventDefault();
    // The block viewer steps blocks on Left and Right (a window listener): these keys are the calendar's.
    e.stopPropagation();
  }

  return (
    <div ref={root} className={cn("relative inline-flex min-w-0", className)}>
      <Button
        ref={trigger}
        variant="outline"
        size="sm"
        aria-label={selected ? `${label}: ${dateOf(selected.capturedAt)}${selected.note ? ` (${selected.note})` : ""}. Choose a capture date` : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onTriggerKey}
        className="w-full min-w-0 justify-between"
      >
        <span className="truncate">{selected ? `${dateOf(selected.capturedAt)}${selected.note ? ` (${selected.note})` : ""}` : label}</span>
        <CalendarDays className="size-3 shrink-0" aria-hidden />
      </Button>
      {open &&
        place &&
        createPortal(
          <div
            ref={panel}
            id={`${id}-panel`}
            role="dialog"
            aria-label={`${label}: choose a capture date`}
            tabIndex={-1}
            onKeyDown={onPanelKey}
            style={{ left: place.left, top: place.top, bottom: place.bottom, width: PANEL_WIDTH }}
            className="fixed z-50 max-w-[calc(100vw-16px)] rounded-lg border bg-popover p-2 text-[13px] text-popover-foreground shadow-[0_12px_32px_-8px_rgb(0_0_0/0.35)] outline-none"
          >
            <div className="mb-1 flex items-center gap-1">
              <Button variant="ghost" size="icon-sm" disabled={earlier == null} onClick={() => showMonth(earlier)} aria-label="The month with a capture before this one">
                <ChevronLeft className="size-3.5" aria-hidden />
              </Button>
              <p className="flex-1 text-center font-medium" aria-live="polite">
                {monthLabel(shown)}
              </p>
              <Button variant="ghost" size="icon-sm" disabled={later == null} onClick={() => showMonth(later)} aria-label="The month with a capture after this one">
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>
            </div>
            <table role="grid" aria-label={monthLabel(shown)} className="w-full table-fixed border-separate border-spacing-0.5">
              <thead>
                <tr>
                  {WEEKDAYS.map((d) => (
                    <th key={d} scope="col" className="pb-1 text-center font-mono text-[10px] font-normal text-muted-foreground">
                      {d}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={week[0].key}>
                    {week.map((day) => {
                      const here = day.inMonth ? (byDay.get(day.key) ?? []) : [];
                      const on = here.includes(value);
                      const focused = here.includes(cursor);
                      if (!here.length) {
                        return (
                          <td key={day.key} className="p-0 text-center">
                            <span aria-hidden={!day.inMonth} className={cn("grid h-8 place-items-center rounded-md tabular-nums text-muted-foreground/45", !day.inMonth && "invisible")}>
                              {day.d}
                            </span>
                          </td>
                        );
                      }
                      const latest = captures[here[0]];
                      return (
                        <td key={day.key} className="p-0 text-center" aria-selected={on}>
                          <button
                            type="button"
                            tabIndex={-1}
                            onPointerMove={() => !focused && setCursor(here[0])}
                            onClick={() => pick(here[0])}
                            aria-label={`${longDateOf(latest.capturedAt)}, ${here.length === 1 ? "one capture" : `${here.length} captures`}${latest.note ? `, ${latest.note}` : ""}`}
                            aria-pressed={on}
                            className={cn(
                              "relative grid h-8 w-full cursor-pointer place-items-center rounded-md font-medium tabular-nums outline-none touch:h-10",
                              on ? "bg-primary text-primary-foreground" : "bg-primary/12 text-primary",
                              focused && !on && "bg-primary/25",
                              focused && "ring-2 ring-primary/50",
                            )}
                          >
                            {day.d}
                            {here.length > 1 && <span aria-hidden className={cn("absolute bottom-1 size-1 rounded-full", on ? "bg-primary-foreground" : "bg-primary")} />}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1.5 border-t pt-1.5 text-[11px] text-muted-foreground">
              {at && (
                <p>
                  <span className="text-foreground">{dateOf(at.capturedAt)}</span>
                  {at.note ? ` · ${at.note}` : ""}
                </p>
              )}
              {sameDay.length > 1 && (
                <div className="mt-1 flex flex-wrap gap-1" role="group" aria-label="Captures that day">
                  {sameDay.map((i) => (
                    <Button key={i} variant="outline" size="sm" active={i === value} aria-pressed={i === value} onClick={() => pick(i)} className="h-6 px-1.5 font-mono text-[11px] tabular-nums">
                      {timeOf(captures[i].capturedAt)}
                    </Button>
                  ))}
                </div>
              )}
              <p className="mt-1 flex items-center gap-1.5">
                <span aria-hidden className="inline-block size-2.5 rounded-[3px] bg-primary/25" />
                Days with a capture of this page
              </p>
            </div>
          </div>,
          place.host,
        )}
    </div>
  );
}
