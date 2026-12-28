import type { Metadata } from "next";
import { Suspense } from "react";
import { Wall, WallFallback } from "@/components/wall";
import { AccountDeletedNotice } from "@/components/account-deleted-notice";
import { FIRST_COUNTS_SRC, FIRST_WALL_SRC } from "@/lib/data-source";

export const metadata: Metadata = { title: "Blocks" };

/** The wall of blocks. It was the home page until 22 Dec 2026; the home address now sends its old links here. */
export default function BlocksRoute() {
  return (
    <>
      {/* Starts the wall's first data requests while the JavaScript is still
          downloading; the wall's own fetches then reuse the responses. */}
      <link rel="preload" as="fetch" href={FIRST_WALL_SRC} crossOrigin="anonymous" />
      {FIRST_COUNTS_SRC && <link rel="preload" as="fetch" href={FIRST_COUNTS_SRC} crossOrigin="anonymous" />}
      <Suspense fallback={<WallFallback />}>
        <Wall />
      </Suspense>
      <AccountDeletedNotice />
    </>
  );
}
