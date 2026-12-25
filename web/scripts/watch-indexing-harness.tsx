"use client";

// A stand-in page for trying and testing src/components/watch-indexing-request.tsx before Watch's own page and
// server exist. scripts/watch-indexing-request.browser.mjs mounts it at /watch-indexing-harness for as long as it
// runs, and takes it away again. Everything here is made up: two accounts, two stores that do not exist, and a
// pretend server that lives in this page's address so a reload reads back what was "saved". Nothing is fetched.
//
// What it pretends, and who owns the real thing:
//   - the server's answer to a save, and the status it gives back      Platform, BLIMP-79
//   - the choice of store once it is published, and a full watchlist   Web, BLIMP-80 on top of BLIMP-66

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { WatchIndexingRequest, type IndexingStatus } from "@/components/watch-indexing-request";
import { cn } from "@/lib/utils";

type Account = "a" | "b";
type Choice = "none" | "kept" | "watching";
type Store = { address: string; name: string };

const STORES: Store[] = [
  { address: "beanpost.example", name: "Beanpost" },
  { address: "www.kiln-and-clay.example/shop", name: "Kiln & Clay" },
];
// Account A's one place is taken; account B has a free one.
const ACCOUNTS: Record<Account, { label: string; watching: string | null }> = {
  a: { label: "Account A", watching: "Leaf Club" },
  b: { label: "Account B", watching: null },
};

/** What the pretend server remembers. It is written into the page's address, so a reload starts from it. */
type Server = {
  account: Account;
  store: number;
  /** Saved requests, as "account:store". */
  requested: string[];
  /** Stores whose publication is confirmed. */
  published: number[];
  /** Staff approvals so far, per store. They never reach the customer. */
  approvals: number[];
  /** Stores staff declined, with the reason they wrote for the customer. */
  declined?: Record<string, string>;
  choice: Record<string, Choice>;
};

const DECLINE_REASON = "This address is a marketplace listing, not a store of its own. <b>Send us</b> the brand's own site and we will look again.";

const fresh = (): Server => ({ account: "a", store: 0, requested: [], published: [], approvals: [0, 0], choice: {} });

function read(text: string | undefined): Server {
  try {
    const s = JSON.parse(text ?? "") as Server;
    if ((s.account === "a" || s.account === "b") && STORES[s.store] && Array.isArray(s.requested) && Array.isArray(s.published) && Array.isArray(s.approvals) && s.choice && typeof s.choice === "object") return s;
  } catch {}
  return fresh();
}

type Held = { resolve: () => void; reject: (e: Error) => void };

export default function WatchIndexingHarness({ initial }: { initial?: string }) {
  const [server, setServer] = useState(() => read(initial));
  const [next, setNext] = useState<"save" | "fail" | "hold">("save");
  const [failSwitch, setFailSwitch] = useState(false);
  const [received, setReceived] = useState(0);
  const [held, setHeld] = useState(0);
  const waiting = useRef<Held[]>([]);
  const mode = useRef(next);

  const latest = useRef(server);
  const keep = (change: (s: Server) => Server) => {
    const now = change(latest.current);
    latest.current = now;
    setServer(now);
    window.history.replaceState(null, "", `?state=${encodeURIComponent(JSON.stringify(now))}`);
  };

  const key = `${server.account}:${server.store}`;
  const store = STORES[server.store];
  // A declined store reads "declined" only for an account that asked for it; anyone else still sees the form.
  const reason = server.declined?.[server.store];
  const asked = server.requested.includes(key);
  const status: IndexingStatus = server.published.includes(server.store) ? "published" : asked && reason !== undefined ? "declined" : asked ? "requested" : "none";

  // The pretend server. A request is saved for the account and store that sent it, whoever is on screen by then.
  const save = (from: string) => {
    setReceived((n) => n + 1);
    // Asking again after a decline puts the store back in line: the decline is cleared.
    const remember = () =>
      keep((s) => {
        const declined = { ...s.declined };
        delete declined[from.split(":")[1]];
        return { ...s, declined, requested: s.requested.includes(from) ? s.requested : [...s.requested, from] };
      });
    if (mode.current === "fail") return Promise.reject(new Error("staff-only reason: held by the crawl policy"));
    if (mode.current === "save") return Promise.resolve().then(remember);
    return new Promise<void>((resolve, reject) => {
      waiting.current.push({ resolve: () => (remember(), resolve()), reject });
      setHeld(waiting.current.length);
    });
  };
  const settle = (how: "resolve" | "reject") => {
    for (const h of waiting.current.splice(0)) {
      if (how === "resolve") h.resolve();
      else h.reject(new Error("staff-only reason: capture failed twice"));
    }
    setHeld(0);
  };
  const choose = (m: typeof next) => {
    mode.current = m;
    setNext(m);
  };

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6">
      <div data-testid="customer" className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(260px,1fr)]">
        <section className="overflow-hidden rounded-2xl border bg-card">
          <div className="border-b bg-muted/60 px-5 py-5 sm:px-6">
            <p className="text-[12px] font-medium text-muted-foreground">Competitor Watch</p>
            <h1 className="font-heading text-[26px] font-extrabold tracking-[-0.03em]">{store.name}</h1>
            <p className="text-[13px] break-all text-muted-foreground">{store.address}</p>
          </div>
          <div data-testid="request" className="px-5 py-5 sm:px-6">
            <WatchIndexingRequest accountKey={server.account} address={store.address} status={status} declineReason={reason} onSave={() => save(key)}>
              <Selection
                key={key}
                store={store.name}
                current={ACCOUNTS[server.account].watching}
                choice={server.choice[key] ?? "none"}
                failNext={failSwitch}
                onFailed={() => setFailSwitch(false)}
                onChoice={(choice) => keep((s) => ({ ...s, choice: { ...s.choice, [key]: choice } }))}
              />
            </WatchIndexingRequest>
          </div>
        </section>
        <aside className="rounded-2xl border bg-card px-5 py-5">
          <h2 className="text-[13px] font-medium text-muted-foreground">Your watchlist</h2>
          <p data-testid="watchlist" className="mt-1 text-[16px] font-bold">
            {server.choice[key] === "watching" ? store.name : (ACCOUNTS[server.account].watching ?? "No store yet")}
          </p>
        </aside>
      </div>

      <section data-testid="controls" aria-label="Test controls" className="rounded-2xl border border-dashed px-5 py-4 text-[13px]">
        <h2 className="font-semibold">Test controls · not part of the product</h2>
        <p className="text-muted-foreground">Made-up stores and accounts. This panel plays the server, staff and a second customer.</p>
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
          <div className="flex gap-1.5"><dt>Saves received</dt><dd data-testid="received" className="font-semibold text-foreground">{received}</dd></div>
          <div className="flex gap-1.5"><dt>Held</dt><dd data-testid="held" className="font-semibold text-foreground">{held}</dd></div>
          <div className="flex gap-1.5"><dt>Staff approvals</dt><dd data-testid="approvals" className="font-semibold text-foreground">{server.approvals[server.store]}</dd></div>
        </dl>
        <Row label="Signed in as">
          {(["a", "b"] as const).map((a) => (
            <Tool key={a} on={server.account === a} onClick={() => keep((s) => ({ ...s, account: a }))}>{ACCOUNTS[a].label}</Tool>
          ))}
        </Row>
        <Row label="Searched for">
          {STORES.map((s, i) => (
            <Tool key={s.address} on={server.store === i} onClick={() => keep((v) => ({ ...v, store: i }))}>{s.name}</Tool>
          ))}
        </Row>
        <Row label="The next save">
          <Tool on={next === "save"} onClick={() => choose("save")}>Is saved</Tool>
          <Tool on={next === "fail"} onClick={() => choose("fail")}>Fails</Tool>
          <Tool on={next === "hold"} onClick={() => choose("hold")}>Waits</Tool>
          <Tool onClick={() => settle("resolve")}>Answer waiting saves</Tool>
          <Tool onClick={() => settle("reject")}>Fail waiting saves</Tool>
        </Row>
        <Row label="Staff and server">
          <Tool onClick={() => keep((s) => ({ ...s, approvals: s.approvals.map((n, i) => (i === s.store ? Math.min(2, n + 1) : n)) }))}>Approve a check</Tool>
          <Tool onClick={() => keep((s) => ({ ...s, declined: { ...s.declined, [s.store]: DECLINE_REASON } }))}>Decline with a reason</Tool>
          <Tool onClick={() => keep((s) => ({ ...s, published: s.published.includes(s.store) ? s.published : [...s.published, s.store] }))}>Confirm publication</Tool>
          <Tool on={failSwitch} onClick={() => setFailSwitch((f) => !f)}>The next switch fails</Tool>
          <Tool onClick={() => (settle("reject"), choose("save"), setFailSwitch(false), setReceived(0), keep(fresh))}>Start again</Tool>
        </Row>
      </section>
    </main>
  );
}

/**
 * The choice of store once it is published. In the app this is the existing Watch selection (the Watch button and
 * its swap); it is played here only to show where the indexing form hands over, and that a full list keeps its
 * store until the switch is confirmed and through a switch that fails.
 */
function Selection({ store, current, choice, failNext, onFailed, onChoice }: { store: string; current: string | null; choice: Choice; failNext: boolean; onFailed: () => void; onChoice: (c: Choice) => void }) {
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const swap = () => {
    if (failNext) return onFailed(), setFailed(true);
    setAsking(false);
    setFailed(false);
    onChoice("watching");
  };
  const title = "font-heading text-[17px] font-bold tracking-[-0.01em]";
  if (choice === "watching") return <p className={title}>You&rsquo;re watching {store}</p>;
  return (
    <div data-testid="selection" className="flex flex-col gap-3">
      {asking && current ? (
        <>
          <p className={title}>Replace {current} with {store}?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={swap}>Confirm switch</Button>
            <Button size="lg" variant="outline" onClick={() => (setAsking(false), setFailed(false))}>Go back</Button>
          </div>
        </>
      ) : (
        <>
          <p className={title}>{choice === "kept" ? `You kept ${current}` : `${store} is available`}</p>
          <div className="flex flex-wrap gap-2">
            {current ? <Button size="lg" onClick={() => setAsking(true)}>Switch to {store}</Button> : <Button size="lg" onClick={swap}>Watch {store}</Button>}
            {current && choice !== "kept" && <Button size="lg" variant="outline" onClick={() => onChoice("kept")}>Keep {current}</Button>}
          </div>
        </>
      )}
      {failed && <p role="alert" className="text-[13px] text-destructive">Your watchlist hasn&rsquo;t changed. Please try again.</p>}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="mt-3 flex flex-wrap items-center gap-2">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function Tool({ on, onClick, children }: { on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn("h-8 rounded-lg border bg-card px-2.5 text-[12px] font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:h-11", on && "border-primary bg-primary text-primary-foreground hover:bg-primary")}
    >
      {children}
    </button>
  );
}
