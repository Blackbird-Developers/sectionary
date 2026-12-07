import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteProfileSkeleton, SiteProfileView } from "@/components/site-profile";

// Params typed by hand rather than with the generated PageProps helper: CI
// type-checks before `next build` has generated it.
type Props = { params: Promise<{ host: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host } = await params;
  return { title: decodeURIComponent(host) };
}

export default async function SiteRoute({ params }: Props) {
  const { host } = await params;
  // Hosts are stored lower-case, and a pasted link may not be.
  // Suspense: the view reads its tab from the URL (useSearchParams).
  return (
    <Suspense fallback={<SiteProfileSkeleton />}>
      <SiteProfileView host={decodeURIComponent(host).toLowerCase()} />
    </Suspense>
  );
}
