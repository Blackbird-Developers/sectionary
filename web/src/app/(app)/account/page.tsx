import type { Metadata } from "next";
import { currentUser, safeNext, sessionsOf } from "@/server/auth";
import { NAME_MAX, onboardingAnswers, type SessionUser } from "@/server/accounts";
import { authConfigured } from "@/server/supabase-auth";
import { accessOf, can, freeDailyViews, inTrial, priceIds, viewLimit } from "@/server/plans";
import { listApiKeys, MAX_KEYS } from "@/server/api-keys";
import { configuredOrigin } from "@/server/site-url";
import { ApiKeysCard } from "@/components/api-keys-card";
import QRCode from "qrcode";
import { otpauthUrl, twoStepConfigured } from "@/server/totp";
import { pendingSetupSecret, recoveryCodesLeft } from "@/server/two-step";
import { TwoStepCard } from "@/components/two-step-card";
import { FollowEmailCard } from "@/components/following-tests";
import { viewsToday } from "@/server/views";
import { openBillingPortal, signOutAction } from "./actions";
import { SignInForm, TermsNote } from "@/components/sign-in-form";
import { PlanPicker } from "@/components/plan-picker";
import { Button } from "@/components/ui/button";
import { AccountTabs } from "@/components/account-tabs";
import { InterestsCard, ProfileCard } from "@/components/profile-card";
import { SessionsCard } from "@/components/sessions-card";
import { Contact } from "@/components/legal-page";
import { accountTabFor } from "@/lib/account-tabs";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : null);
const PLAN_NAME = { free: "Free", pro: "Pro", team: "Team" } as const;

const BILLING_NOTE: Record<string, string> = {
  none: "There is no billing account yet. Upgrade first and it appears here.",
  error: "Paddle did not answer just now. Try Manage billing again in a minute.",
};

/** After Google sign-in on our own address comes back without signing in (auth/[provider]/callback). */
const SIGN_IN_NOTE: Record<string, string> = {
  cancelled: "Google sign-in was cancelled. Choose a way to sign in below.",
  failed: "Google sign-in didn't finish. Try again, or use your email.",
};

const row = "flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-4";
const term = "text-[13px] font-medium sm:w-32 sm:shrink-0";

/** A read that must not take the page down with it (a table from a migration not run yet): logs and answers null. */
const soft = <T,>(what: string, read: Promise<T>): Promise<T | null> =>
  read.catch((error) => {
    console.error(`[account] ${what}`, error instanceof Error ? error.message : error);
    return null;
  });

/**
 * SEC-27 sign-in and the account; SEC-28 plan and billing. Signed in, the
 * page is five sections, one per address (/account?tab=…, lib/account-tabs.ts),
 * and only the one asked for is read and drawn.
 */
export default async function AccountPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const user = await currentUser();

  if (!user) {
    const next = safeNext(params.next, "/account");
    return (
      <div className="mx-auto flex w-full max-w-md flex-col gap-4 py-6 sm:py-12">
        <div>
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Log in or sign up</h1>
          <p className="mt-1 text-[14px] text-muted-foreground text-pretty">No password. New here? The same steps make your account.</p>
        </div>
        {typeof params.sign_in === "string" && SIGN_IN_NOTE[params.sign_in] ? (
          <p role="alert" className="rounded-lg border p-3 text-[13px] text-muted-foreground">{SIGN_IN_NOTE[params.sign_in]}</p>
        ) : null}
        {authConfigured() ? (
          <>
            <SignInForm next={next} />
            <TermsNote />
          </>
        ) : (
          <p className="rounded-lg border border-dashed p-4 text-[13px] text-muted-foreground">Sign-in is not switched on for this deployment yet.</p>
        )}
      </div>
    );
  }

  const access = accessOf(user);
  const tab = accountTabFor(params);
  const pastDue = user.planStatus === "past_due";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 py-2 sm:py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Account</h1>
          <p className="mt-1 truncate text-[14px] text-muted-foreground">{user.email}</p>
        </div>
        <form action={signOutAction}>
          <Button type="submit" variant="outline">Sign out</Button>
        </form>
      </div>

      {pastDue && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
          <div className="min-w-0">
            <p className="text-[14px] font-medium">The last payment failed</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">Update your card to keep {PLAN_NAME[user.plan]}.</p>
          </div>
          {user.paddleCustomerId && (
            <form action={openBillingPortal}>
              <input type="hidden" name="target" value="overview" />
              <Button type="submit">Update card</Button>
            </form>
          )}
        </div>
      )}

      <AccountTabs active={tab} />

      {tab === "profile" && <ProfileSection user={user} />}
      {tab === "plan" && <PlanSection user={user} billingNote={typeof params.billing === "string" ? BILLING_NOTE[params.billing] : undefined} />}
      {tab === "security" && <SecuritySection user={user} twoStep={typeof params.two_step === "string" ? params.two_step : undefined} />}
      {tab === "emails" && (
        <>
          {/* The email about the stores the account follows (A/B tests, Following). Draws nothing before migration 34 runs. */}
          <FollowEmailCard />
          <p className="text-[13px] text-muted-foreground">Sign-in codes and messages about your plan always come by email.</p>
        </>
      )}
      {tab === "api-keys" && <ApiSection user={user} full={can(access, "mcp")} />}
    </div>
  );
}

async function ProfileSection({ user }: { user: SessionUser }) {
  const answers = await soft("interests", onboardingAnswers(user.id));
  return (
    <>
      <ProfileCard name={user.name} email={user.email} avatarUrl={user.avatarUrl} nameMax={NAME_MAX} />
      {answers && <InterestsCard answers={answers} />}
      <section aria-labelledby="delete-title" className="flex flex-col gap-1 rounded-xl border border-dashed p-4">
        <h2 id="delete-title" className="font-heading text-[15px] font-semibold">Delete account</h2>
        <p className="text-[13px] text-muted-foreground text-pretty [&_a]:font-medium [&_a]:text-link [&_a]:underline-offset-4 hover:[&_a]:underline">
          To delete your account and what you saved in it, write from this address to <Contact subject="Delete my account" />. We answer within 30 days.
          {user.plan !== "free" && !user.cancelAt && " Cancel your plan first, under Plan & billing."}
        </p>
      </section>
    </>
  );
}

async function PlanSection({ user, billingNote }: { user: SessionUser; billingNote?: string }) {
  const access = accessOf(user);
  const trial = user.plan === "free" && inTrial(user);
  const limit = viewLimit(access);
  const used = limit === null ? 0 : await viewsToday(`u:${user.id}`);
  const paid = user.plan !== "free";
  const status = user.planStatus === "past_due" ? "Payment failed" : trial ? "On trial" : paid && user.cancelAt ? "Cancelled" : paid ? "Active" : null;

  return (
    <>
      <section aria-labelledby="plan-title" className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 id="plan-title" className="font-heading text-[15px] font-semibold">Your plan</h2>
          <div className="flex flex-wrap gap-2">
            {!paid && (
              <a href="#plans" className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/80 focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                Upgrade
              </a>
            )}
            {user.paddleCustomerId && (
              <form action={openBillingPortal}>
                <input type="hidden" name="target" value="overview" />
                <Button type="submit" variant="outline">Manage billing</Button>
              </form>
            )}
            {user.paddleCustomerId && paid && !user.cancelAt && (
              <form action={openBillingPortal}>
                <input type="hidden" name="target" value="cancel" />
                <Button type="submit" variant="ghost">Cancel plan</Button>
              </form>
            )}
          </div>
        </div>
        <dl className="flex flex-col divide-y">
          <div className={row}>
            <dt className={term}>Plan</dt>
            <dd className="text-[13px]">
              <span className="font-medium">{trial ? "Pro trial" : PLAN_NAME[user.plan]}</span>
              {trial && user.trialEndsAt && <span className="text-muted-foreground"> · everything in Pro until {day(user.trialEndsAt)}, then Free. No card needed.</span>}
              {!trial && !paid && user.trialEndsAt && <span className="text-muted-foreground"> · your Pro trial ended {day(user.trialEndsAt)}</span>}
            </dd>
          </div>
          {status && (
            <div className={row}>
              <dt className={term}>Status</dt>
              <dd className={cn("text-[13px]", user.planStatus === "past_due" && "text-destructive")}>{status}</dd>
            </div>
          )}
          {user.plan === "team" && (
            <div className={row}>
              <dt className={term}>Seats</dt>
              <dd className="text-[13px] tabular-nums">{user.seats}</dd>
            </div>
          )}
          {paid && user.cancelAt && (
            <div className={row}>
              <dt className={term}>Ends</dt>
              <dd className="text-[13px]">{day(user.cancelAt)}<span className="text-muted-foreground">, then Free</span></dd>
            </div>
          )}
          {paid && !user.cancelAt && user.renewsAt && (
            <div className={row}>
              <dt className={term}>Renews</dt>
              <dd className="text-[13px]">{day(user.renewsAt)}</dd>
            </div>
          )}
          {limit !== null && (
            <div className={row}>
              <dt className={term}>Today</dt>
              <dd className="flex min-w-0 flex-1 flex-col gap-1.5 text-[13px]">
                <p><span className="font-mono tabular-nums">{Math.min(used, limit)} of {limit}</span> blocks opened</p>
                <div
                  role="progressbar"
                  aria-label="Blocks opened today"
                  aria-valuemin={0}
                  aria-valuemax={limit}
                  aria-valuenow={Math.min(used, limit)}
                  className="h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-muted"
                >
                  <div className={cn("h-full rounded-full", used >= limit ? "bg-destructive" : "bg-foreground")} style={{ width: `${limit ? Math.min(100, (used / limit) * 100) : 0}%` }} />
                </div>
                <p className="text-muted-foreground text-pretty">
                  Free opens {freeDailyViews()} blocks a day, with the Store and Block type filters; your boards stay readable. The count starts again at midnight UTC.
                </p>
              </dd>
            </div>
          )}
        </dl>
        {billingNote && <p className="text-[13px] text-muted-foreground">{billingNote}</p>}
      </section>

      <PlanPicker
        plan={user.plan}
        userId={user.id}
        email={user.email}
        prices={priceIds()}
        clientToken={process.env.PADDLE_CLIENT_TOKEN ?? null}
        paddleEnv={process.env.PADDLE_ENV ?? "sandbox"}
      />
    </>
  );
}

async function SecuritySection({ user, twoStep }: { user: SessionUser; twoStep?: string }) {
  let setup: { qrSvg: string; secret: string } | null = null;
  if (!user.twoStepSince && twoStep === "setup" && twoStepConfigured()) {
    const secret = await pendingSetupSecret(user.id).catch(() => null);
    if (secret) setup = { secret, qrSvg: await QRCode.toString(otpauthUrl(secret, user.email), { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }) };
  }
  const sessions = await soft("sessions", sessionsOf(user.id));
  return (
    <>
      <TwoStepCard
        since={user.twoStepSince}
        codesLeft={user.twoStepSince ? await recoveryCodesLeft(user.id) : 0}
        setup={setup}
        configured={twoStepConfigured()}
        note={twoStep === "unavailable" ? "Two-step sign-in could not start just now. Try again in a minute." : undefined}
      />
      <SessionsCard sessions={sessions ?? []} />
    </>
  );
}

async function ApiSection({ user, full }: { user: SessionUser; full: boolean }) {
  // Null before migration 13 (api_keys) runs: the page still works.
  const apiKeys = await soft("api keys", listApiKeys(user.id));
  if (!apiKeys) return <p className="rounded-lg border border-dashed p-4 text-[13px] text-muted-foreground">API keys are not available just now. Try again in a minute.</p>;
  return <ApiKeysCard keys={apiKeys} endpoint={`${configuredOrigin() ?? "http://localhost:3000"}/api/mcp`} full={full} max={MAX_KEYS} />;
}
