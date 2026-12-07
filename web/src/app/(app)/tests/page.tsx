import type { Metadata } from "next";
import { Suspense } from "react";
import { LibraryTestsSkeleton, LibraryTestsView } from "@/components/library-tests";

export const metadata: Metadata = { title: "A/B tests" };

export default function TestsRoute() {
  // Suspense: the page reads its filters from the URL (useSearchParams).
  return (
    <Suspense fallback={<LibraryTestsSkeleton />}>
      <LibraryTestsView />
    </Suspense>
  );
}
