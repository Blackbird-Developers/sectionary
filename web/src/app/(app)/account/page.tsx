import type { Metadata } from "next";
import { currentUser, safeNext } from "@/server/auth";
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
import { openBillingPortal, signOutAction, signOutEverywhereAction } from "./actions";
import { SignInForm, TermsNote } from "@/components/sign-in-form";
import { PlanPicker } from "@/components/plan-picker";
import { DeleteAccountCard } from "@/components/delete-account-card";
import { liveSubscription } from "@/server/account-deletion";
import { Button } from "@/components/ui/button";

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

/** SEC-27 sign-in and the account; SEC-28 plan and billing. */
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
  const trial = user.plan === "free" && inTrial(user);
  const limit = viewLimit(access);
  const used = limit === null ? 0 : await viewsToday(`u:${user.id}`);
  let setup: { qrSvg: string; secret: string } | null = null;
  if (!user.twoStepSince && params.two_step === "setup" && twoStepConfigured()) {
    const secret = await pendingSetupSecret(user.id).catch(() => null);
    if (secret) setup = { secret, qrSvg: await QRCode.toString(otpauthUrl(secret, user.email), { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }) };
  }
  const billingNote = typeof params.billing === "string" ? BILLING_NOTE[params.billing] : undefined;
  // Null hides the card: before migration 13 (api_keys) runs, the page still works.
  const apiKeys = await listApiKeys(user.id).catch((error) => {
    console.error("[account] api keys", error instanceof Error ? error.message : error);
    return null;
  });

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 py-2 sm:py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Account</h1>
          <p className="mt-1 truncate text-[14px] text-muted-foreground">{user.email}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={signOutEverywhereAction}>
            <Button type="submit" variant="ghost">Sign out everywhere</Button>
          </form>
          <form action={signOutAction}>
            <Button type="submit" variant="outline">Sign out</Button>
          </form>
        </div>
      </div>

      <section id="plan" aria-label="Your plan" className="scroll-mt-20 flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="font-heading text-[15px] font-semibold">{trial ? "Pro trial" : PLAN_NAME[user.plan]}{user.plan === "team" && ` · ${user.seats} seats`}</p>
          {trial && user.trialEndsAt && <p className="text-[13px] text-muted-foreground">Everything in Pro until {day(user.trialEndsAt)}, then Free. No card needed.</p>}
          {!trial && user.plan === "free" && user.trialEndsAt && <p className="text-[13px] text-muted-foreground">Your Pro trial ended {day(user.trialEndsAt)}. Free opens {freeDailyViews()} blocks a day, with the Store and Block type filters; your boards stay readable.</p>}
          {user.planStatus === "past_due" && <p className="text-[13px] text-destructive">The last payment failed. Update your card in Manage billing.</p>}
          {user.cancelAt && user.plan !== "free" && <p className="text-[13px] text-muted-foreground">Ends {day(user.cancelAt)}, then Free.</p>}
          {!user.cancelAt && user.renewsAt && user.plan !== "free" && <p className="text-[13px] text-muted-foreground">Renews {day(user.renewsAt)}.</p>}
        </div>
        {limit !== null && (
          <p className="text-[13px] text-muted-foreground">
            <span className="font-mono tabular-nums text-foreground">{used} of {limit}</span> blocks opened today. The count starts again at midnight UTC.
          </p>
        )}
        {user.paddleCustomerId && (
          <div className="flex flex-wrap gap-2">
            <form action={openBillingPortal}>
              <input type="hidden" name="target" value="overview" />
              <Button type="submit" variant="outline">Manage billing</Button>
            </form>
            {user.plan !== "free" && !user.cancelAt && (
              <form action={openBillingPortal}>
                <input type="hidden" name="target" value="cancel" />
                <Button type="submit" variant="ghost">Cancel plan</Button>
              </form>
            )}
          </div>
        )}
        {billingNote && <p className="text-[13px] text-muted-foreground">{billingNote}</p>}
      </section>

      <div id="security" className="scroll-mt-20">
      <TwoStepCard
        since={user.twoStepSince}
        codesLeft={user.twoStepSince ? await recoveryCodesLeft(user.id) : 0}
        setup={setup}
        configured={twoStepConfigured()}
        note={params.two_step === "unavailable" ? "Two-step sign-in could not start just now. Try again in a minute." : undefined}
      />
      </div>

      {/* The email about the stores the account follows (A/B tests, Following). Draws nothing before migration 34 runs. */}
      <div id="emails" className="scroll-mt-20 empty:hidden">
        <FollowEmailCard />
      </div>

      {apiKeys && (
        <div id="api-keys" className="scroll-mt-20">
        <ApiKeysCard keys={apiKeys} endpoint={`${configuredOrigin() ?? "http://localhost:3000"}/api/mcp`} full={can(access, "mcp")} max={MAX_KEYS} />
        </div>
      )}

      <PlanPicker
        plan={user.plan}
        userId={user.id}
        email={user.email}
        prices={priceIds()}
        clientToken={process.env.PADDLE_CLIENT_TOKEN ?? null}
        paddleEnv={process.env.PADDLE_ENV ?? "sandbox"}
      />

      {/* Deleting the account (migration 40). Last on the page, away from everyday settings. */}
      <div id="delete" className="scroll-mt-20">
        <DeleteAccountCard email={user.email} twoStep={Boolean(user.twoStepSince)} paidPlan={liveSubscription(user)} />
      </div>
    </div>
  );
}
