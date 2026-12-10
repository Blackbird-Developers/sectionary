"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { saveOnboardingAction, saveProfileAction, type ProfileState } from "@/app/(app)/account/actions";
import { Avatar } from "@/components/account-menu";
import { field } from "@/components/sign-in-form";
import { Button } from "@/components/ui/button";
import { PAGES, ROLES } from "@/lib/sign-in";
import { INDUSTRY_LABEL } from "@/lib/stores";
import { cn } from "@/lib/utils";

const idle: ProfileState = { status: "idle" };

/** Who the account is: the photo (from Google, or a letter), the name, which can be changed, and the email, which cannot. */
export function ProfileCard({ name, email, avatarUrl, nameMax }: { name: string | null; email: string; avatarUrl: string | null; nameMax: number }) {
  const id = useId();
  const [state, save, pending] = useActionState(saveProfileAction, idle);
  const shown = state.status === "idle" ? (name ?? "") : state.name;
  const error = state.status === "error" ? state.message : null;

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <h2 id={`${id}-title`} className="font-heading text-[15px] font-semibold">Profile</h2>
      <div className="flex items-center gap-3">
        <Avatar account={{ name: shown || null, email, avatarUrl }} className="size-12 text-[18px]" />
        <div className="min-w-0">
          <p className="truncate text-[14px] font-medium">{shown || email}</p>
          {shown && <p className="truncate text-[13px] text-muted-foreground">{email}</p>}
        </div>
      </div>
      {/* Keyed by the saved name, so the box shows what was stored (trimmed) after a save. */}
      <form action={save} key={shown} className="flex flex-col gap-2" noValidate>
        <label htmlFor={`${id}-name`} className="text-[13px] font-medium">Name</label>
        <div className="flex flex-col gap-2 min-[420px]:flex-row">
          <input
            id={`${id}-name`}
            name="name"
            defaultValue={shown}
            maxLength={nameMax}
            autoComplete="name"
            placeholder="Your name"
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-note`}
            className={cn(field, "min-[420px]:max-w-sm min-[420px]:flex-1")}
          />
          <Button type="submit" size="lg" variant="outline" disabled={pending} className="h-11">
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
        <p id={`${id}-note`} aria-live="polite" className={cn("text-[13px]", error ? "text-destructive" : "text-muted-foreground")}>
          {error ?? (state.status === "saved" ? "Saved." : "Shown in your account menu.")}
        </p>
      </form>
      <dl className="flex flex-col gap-1 border-t pt-4 sm:flex-row sm:items-baseline sm:gap-4">
        <dt className="text-[13px] font-medium sm:w-32 sm:shrink-0">Email</dt>
        <dd className="min-w-0 text-[13px] text-muted-foreground">
          <span className="block truncate text-foreground">{email}</span>
          Sign-in codes are sent here.
        </dd>
      </dl>
    </section>
  );
}

export type Interests = { role: string | null; pages: string[]; industries: string[] };

const INDUSTRIES = Object.entries(INDUSTRY_LABEL).filter(([value]) => value !== "other");
const labels = (values: string[], from: readonly { value: string; label: string }[]) =>
  from.filter((o) => values.includes(o.value)).map((o) => o.label);
const chip = (on: boolean) =>
  cn(
    "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring touch:py-2.5",
    on ? "bg-foreground text-background" : "bg-muted hover:bg-muted/70",
  );

/** The answers to the two questions after the first sign-in, and a way to change them. Nothing reads them for access. */
export function InterestsCard({ answers }: { answers: Interests }) {
  const id = useId();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState(answers.role);
  const [pages, setPages] = useState(answers.pages);
  const [industries, setIndustries] = useState(answers.industries);
  const [failed, setFailed] = useState(false);
  const [saving, startSaving] = useTransition();
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const cancel = () => {
    setRole(answers.role);
    setPages(answers.pages);
    setIndustries(answers.industries);
    setFailed(false);
    setEditing(false);
  };
  const save = () =>
    startSaving(async () => {
      const result = await saveOnboardingAction({ role, pages, industries }).catch(() => ({ ok: false }));
      setFailed(!result.ok);
      if (!result.ok) return;
      setEditing(false);
      router.refresh();
    });

  const rows: [string, string[]][] = [
    ["What you do", labels(answers.role ? [answers.role] : [], ROLES)],
    ["Pages", labels(answers.pages, PAGES)],
    ["Industries", INDUSTRIES.filter(([value]) => answers.industries.includes(value)).map(([, label]) => label)],
  ];

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`${id}-title`} className="font-heading text-[15px] font-semibold">Interests</h2>
          <p className="mt-1 text-[13px] text-muted-foreground text-pretty">What you told us when you joined. It helps us pick designs for you.</p>
        </div>
        {!editing && <Button variant="outline" onClick={() => setEditing(true)}>Edit</Button>}
      </div>

      {!editing ? (
        <dl className="flex flex-col divide-y">
          {rows.map(([label, values]) => (
            <div key={label} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-4">
              <dt className="text-[13px] font-medium sm:w-32 sm:shrink-0">{label}</dt>
              <dd className={cn("text-[13px]", values.length === 0 && "text-muted-foreground")}>{values.length ? values.join(", ") : "Not set"}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="flex flex-col gap-4">
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium">What you do</legend>
            <div className="flex flex-wrap gap-2">
              {ROLES.map(({ value, label }) => (
                <label key={value} className={chip(role === value)}>
                  <input type="radio" name={`${id}-role`} checked={role === value} onChange={() => setRole(value)} className="sr-only" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium">Pages</legend>
            <div className="flex flex-wrap gap-2">
              {PAGES.map(({ value, label }) => {
                const on = pages.includes(value);
                return (
                  <label key={value} className={chip(on)}>
                    <input type="checkbox" checked={on} onChange={() => setPages((p) => toggle(p, value))} className="sr-only" />
                    {on && <Check aria-hidden className="size-3.5" />}
                    {label}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium">Industries</legend>
            <div className="flex flex-wrap gap-2">
              {INDUSTRIES.map(([value, label]) => {
                const on = industries.includes(value);
                return (
                  <label key={value} className={chip(on)}>
                    <input type="checkbox" checked={on} onChange={() => setIndustries((l) => toggle(l, value))} className="sr-only" />
                    {on && <Check aria-hidden className="size-3.5" />}
                    {label}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
            <Button variant="ghost" onClick={cancel} disabled={saving}>Cancel</Button>
            <p aria-live="polite" className={cn("text-[13px] text-destructive", !failed && "sr-only")}>{failed ? "That did not save. Try again in a minute." : ""}</p>
          </div>
        </div>
      )}
    </section>
  );
}
