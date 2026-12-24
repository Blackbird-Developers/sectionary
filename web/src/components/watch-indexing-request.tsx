"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The one note on the form, word for word. */
export const INDEXING_PRIVACY_NOTE =
  "All of your requests are private. You are requesting to index a store that you have not found in our existing library.";
/** All a customer is told from the moment the request is saved until the store is published. */
export const INDEXING_REQUESTED = "Site Indexing Requested";
export const INDEXING_ACTION = "Add to Watch";
/** Shown when staff declined the request, with their reason under it. */
export const INDEXING_DECLINED = "Your request was declined";
export const INDEXING_REASON_LABEL = "Reasoning:";

/**
 * Which request the form makes. `index` (the default): a store that is not in the library. `monitor`: a store that is
 * in the library but not checked weekly yet.
 */
export type WatchRequestKind = "index" | "monitor";
/** The one note on the form for a library store (`kind="monitor"`), word for word. */
export const MONITORING_NOTE = "All of your requests are private.";
/** All a customer is told once a request for a library store is saved, until staff decide. */
export const MONITORING_REQUESTED = "Weekly Monitoring Requested";

/**
 * What the server says about this account's request for this store, and nothing else: `none` before a request,
 * `requested` from the saved request until staff decide, `declined` when staff turned it down (the customer may
 * then ask again, which the server answers with `requested`), `published` once
 * publication is confirmed. Reviews, holds, retries and failures on the way are staff's business and all read
 * `requested` here.
 */
export type IndexingStatus = "none" | "requested" | "declined" | "published";

export type WatchIndexingRequestProps = {
  /** The signed-in account, as any stable string. Never shown. A save that answers after it changed is dropped. */
  accountKey: string;
  /** The store address the customer searched for and did not find. It fills the field and can be corrected. */
  address: string;
  /** From the server, for this account and this store. The same value after a reload gives the same screen. */
  status: IndexingStatus;
  /**
   * With `declined`: the reason staff wrote for the customer, shown as they wrote it, as plain text. Only ever what
   * staff meant the customer to read; notes for staff stay on the server.
   */
  declineReason?: string;
  /**
   * Saves the private request. Resolving means the server has it; rejecting means it has not, and the customer may
   * try again. The reason for a rejection is never shown: it may hold what only staff should read.
   */
  onSave: (address: string) => Promise<unknown>;
  /** Shown once `status` is `published`: the page's own way of choosing the store. This component adds nothing to it. */
  children?: ReactNode;
  className?: string;
  /**
   * "index" (the default, the form as drafted) for a store that is not in the library; "monitor" for a store
   * in the library without weekly checks: no address field (the store's own address is sent), only "All of your
   * requests are private." before it is sent, and "Weekly Monitoring Requested" after.
   */
  kind?: WatchRequestKind;
};

/**
 * The host of a store address typed by a person, lower case, or null when it cannot be one. Read from the text
 * alone: nothing is visited. Takes `store.com`, `www.store.com/shop` and `https://store.com`; refuses anything with
 * a sign-in, a port, another scheme, a bare word or a number address.
 */
export function storeHost(address: string): string | null {
  const text = address.trim();
  if (!text || text.length > 2048 || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const name = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
  return host.length <= 253 && name.test(host) ? host : null;
}

const MESSAGES = {
  address: "Enter the store's web address, like store.com.",
  save: "We couldn't save your request. Please try again.",
} as const;

const field =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3.5 text-[15px] outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive dark:bg-input/30";

/**
 * Asks Blimp to index a store that is not in the library yet (Competitor Watch). One field, one action and one
 * note; once the request is saved, one line and nothing more until staff decide. A declined request says so, with
 * staff's reason, and shows the form again so the customer can ask once more; a published store hands over to the
 * page's own choice of store.
 *
 * It keeps nothing in the browser and starts nothing itself: saving is the page's `onSave`, and what happens to a
 * saved request is decided on the server. A request belongs to one account and one store, so a change of either
 * starts a clean form and drops the answer to a save that was still on its way.
 */
export function WatchIndexingRequest({ accountKey, address, status, declineReason, onSave, children, className, kind = "index" }: WatchIndexingRequestProps) {
  const library = kind === "monitor";
  const id = useId();
  const scope = `${accountKey}\n${kind}\n${address}`;
  const [seen, setSeen] = useState(scope);
  const [value, setValue] = useState(address);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<keyof typeof MESSAGES | null>(null);
  if (seen !== scope) {
    setSeen(scope);
    setValue(address);
    setBusy(false);
    setSaved(false);
    setError(null);
  }
  // "Saved here" stands in only until the server's next word. Once the status moves, the status alone decides, so
  // a request that was sent again after a decline and is declined again shows as declined.
  const [heard, setHeard] = useState(status);
  if (heard !== status) {
    setHeard(status);
    setSaved(false);
  }

  // One mark per account and store while it is on screen. A save holds the mark it started under, so a second
  // press finds it taken, and an answer that comes back under another mark, or none, is not for this screen.
  const live = useRef<object | null>(null);
  const taken = useRef<object | null>(null);
  useEffect(() => {
    const mark = {};
    live.current = mark;
    return () => {
      if (live.current === mark) live.current = null;
    };
  }, [scope]);

  const input = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  // Saved a moment ago on this screen: move a screen reader, and the keyboard, to the line that replaced the form.
  useEffect(() => {
    if (saved) message.current?.focus();
  }, [saved]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const mark = live.current;
    if (!mark || taken.current === mark || (status !== "none" && status !== "declined")) return;
    const text = library ? address.trim() : value.trim();
    if (!storeHost(text)) {
      setError("address");
      input.current?.focus();
      return;
    }
    taken.current = mark;
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await onSave(text);
    } catch {
      ok = false;
    }
    if (taken.current === mark) taken.current = null;
    if (live.current !== mark) return;
    setBusy(false);
    if (ok) setSaved(true);
    else setError("save");
  };

  if (status === "published") return <>{children}</>;

  if (status === "requested" || saved) {
    return (
      <div className={cn("flex items-center gap-3", className)}>
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
          <Check className="size-5" />
        </span>
        <p ref={message} role="status" tabIndex={-1} className="font-heading text-[17px] font-bold tracking-[-0.01em] outline-none">
          {library ? MONITORING_REQUESTED : INDEXING_REQUESTED}
        </p>
      </div>
    );
  }

  const declined = status === "declined";
  // A library address comes from the store record. The customer has no field to correct it.
  const form = library && (!address || !storeHost(address)) ? (
    <p role="status" className={cn("text-[13px] text-muted-foreground", !declined && className)}>
      Weekly monitoring is unavailable for this store.
    </p>
  ) : (
    <form noValidate onSubmit={submit} aria-busy={busy || undefined} className={cn("flex flex-col gap-2", !declined && className)}>
      {!library && (
        <label htmlFor={`${id}-address`} className="text-[13px] font-medium">
          Store address
        </label>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        {!library && <input
          ref={input}
          id={`${id}-address`}
          type="text"
          inputMode="url"
          enterKeyHint="go"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          placeholder="store.com"
          value={value}
          readOnly={busy}
          onChange={(e) => {
            setValue(e.target.value);
            if (error === "address") setError(null);
          }}
          aria-invalid={error === "address" ? true : undefined}
          aria-describedby={`${id}-note${error ? ` ${id}-error` : ""}`}
          className={field}
        />}
        {/* Never disabled: a disabled button drops the keyboard's place. While a save is out, a press does nothing. */}
        <Button type="submit" size="lg" aria-disabled={busy || undefined} aria-describedby={library ? `${id}-note${error ? ` ${id}-error` : ""}` : undefined} className={cn("h-11 px-4 text-[14px] font-semibold", busy && "cursor-default opacity-60 hover:bg-primary")}>
          {INDEXING_ACTION}
        </Button>
      </div>
      <p id={`${id}-error`} aria-live="polite" className={cn("text-[13px] text-destructive", !error && "sr-only")}>
        {error ? MESSAGES[error] : null}
      </p>
      <p id={`${id}-note`} className="flex items-start gap-2 text-[13px] text-pretty text-muted-foreground">
        <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>{library ? MONITORING_NOTE : INDEXING_PRIVACY_NOTE}</span>
      </p>
    </form>
  );

  if (declined) {
    const reason = declineReason?.trim();
    return (
      <div className={cn("flex flex-col gap-5", className)}>
        <div className="flex items-start gap-3">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-destructive/10 text-destructive">
            <X className="size-5" />
          </span>
          <div className="min-w-0 pt-1.5">
            <p role="status" className="font-heading text-[17px] font-bold tracking-[-0.01em]">
              {INDEXING_DECLINED}
            </p>
            {reason && (
              <p className="mt-1 text-[14px] break-words whitespace-pre-line text-pretty text-muted-foreground">
                <span className="font-medium text-foreground">{INDEXING_REASON_LABEL}</span>
                {` ${reason}`}
              </p>
            )}
          </div>
        </div>
        {/* The customer may ask again, for example with a corrected address. */}
        {form}
      </div>
    );
  }

  return form;
}
