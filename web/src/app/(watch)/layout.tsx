import { AppShell } from "@/components/app-shell";

/**
 * The Watch pages, in the same app bar as the library but outside (app), so that its loading.tsx does not apply: a
 * loading screen starts the answer at 200 before the page has asked watchAccess, and a denied page could no longer be a
 * real 404 (BLIMP-66). Keep loading.tsx out of this folder.
 */
export default function WatchLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
