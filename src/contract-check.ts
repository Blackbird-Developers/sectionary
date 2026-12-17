// Compile-time guard for the capture manifest contract. Nothing here runs:
// `npm run typecheck` fails if what the crawler writes stops matching
// web/src/contracts/manifest.ts, which is what the platform's importer reads.
// Change the contract file first (in a `contract` pull request), then the crawler.
import type { BlockInfo, PageMeta, SiteInfo } from './page-script.js';
import type { CrawlerMoment } from './moments.js';
import type { clipAction, RawClip } from './clips.js';
import type { BlockStyleC, OutlineNodeC, PageStylesC } from './style-script.js';
import type { CaptureSettings } from './capture-page.js';
import type { BlockStyle, ManifestAbPage, ManifestAbVersion, ManifestBlock, ManifestCapture, ManifestMoment, ManifestPage, ManifestSite, OutlineNode, PageStyles } from '../web/src/contracts/manifest.js';
import type { CrawlerAbVersion } from './ab-versions.js';
import type { CrawlerAbPage } from './ab-page-versions.js';
import type { observeStore } from './ab-observe.js';
import type { AbObservation } from '../web/src/contracts/ab-tests.js';

type CrawlerBlock = BlockInfo & { viewport: 'desktop' | 'mobile'; file: string | null; error?: string; moment?: CrawlerMoment['kind']; style?: BlockStyleC; outline?: OutlineNodeC[]; motionHint?: RawClip['motionHint']; clip?: CrawlerClip };
/** What capture-page.ts attachClips writes on a block (src/clips.ts and clip-encode.ts). */
type CrawlerClip = { kind: RawClip['motionHint']; action?: ReturnType<typeof clipAction>; file: string | null; width: number; height: number; durationMs: number; bytes: number; rect: { x: number; y: number; width: number; height: number }; error?: string };
type CrawlerSite = { host: string; origin: string } & Partial<SiteInfo>;
type CrawlerPage = { url: string; type: string; slug: string; capturedAt: string } & Partial<PageMeta>;

// Each assignment must compile in the direction the data flows: crawler -> contract.
export const _block = (b: CrawlerBlock): ManifestBlock => b;
export const _site = (s: CrawlerSite): ManifestSite => s;
export const _page = (p: CrawlerPage): ManifestPage => p;
export const _moment = (m: CrawlerMoment): ManifestMoment => m;
// How the page was captured (captures.settings, migration 0029).
export const _capture = (c: CaptureSettings): ManifestCapture => c;
// Design metadata (SEC-31): what style-script.ts measures must fit the contract.
export const _pageStyles = (p: PageStylesC): PageStyles => p;
export const _blockStyle = (s: BlockStyleC): BlockStyle => s;
export const _outline = (o: OutlineNodeC): OutlineNode => o;
// A/B test observations (web/src/contracts/ab-tests.ts): what the tests pass writes, one line per store.
export const _abObservation = (o: Awaited<ReturnType<typeof observeStore>>): AbObservation | null => o;
// Pictures of each version of an A/B test (src/ab-versions.ts): what the capture writes under the manifest's abVersions.
export const _abVersion = (v: CrawlerAbVersion): ManifestAbVersion => v;
// The first screen of each version's page, for a test whose versions are other pages (src/ab-page-versions.ts): abPages.
export const _abPage = (v: CrawlerAbPage): ManifestAbPage => v;
