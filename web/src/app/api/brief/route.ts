import Anthropic from "@anthropic-ai/sdk";
import { assetUrl } from "@/lib/data-source";
import { apiError } from "@/server/db";
import { findBlock } from "@/server/blocks";
import { BRIEF_PAGE_SYSTEM, BRIEF_SYSTEM, briefPageUserText, briefUserText, isBriefTarget, PAGE_BRIEF_MAX_BLOCKS, PAGE_BRIEF_MAX_SHOTS, templateBrief, templatePageBrief } from "@/server/brief";
import { userForRequest, type SessionUser } from "@/server/accounts";
import { accessOf, can, isPaid, planRequired } from "@/server/plans";
import { hit, RateLimitError, type Limit } from "@/server/rate-limit";
import { fromAnotherSite } from "@/server/staff";
import { siteOrigin } from "@/server/site-url";
import type { Block } from "@/contracts/block";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Opus for the brief (docs/PLAN.md section 6); BRIEF_MODEL overrides it.
const MODEL = process.env.BRIEF_MODEL || "claude-opus-5";
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/**
 * The screenshot as base64, fetched by the server so it also works when the
 * image lives on localhost or a private bucket. Skipped (text-only brief) when
 * it is missing, over the API's 5 MB limit, or taller than the 8000 px maximum.
 */
async function screenshot(block: Block, origin: string): Promise<Anthropic.Beta.BetaImageBlockParam | null> {
  if (!block.src) return null;
  const scale = block.viewport === "mobile" ? 2 : 1;
  if (block.h * scale > 7900 || block.w * scale > 7900) return null;
  try {
    const res = await fetch(new URL(assetUrl(block.src), origin), { signal: AbortSignal.timeout(10_000) });
    const type = res.headers.get("content-type")?.split(";")[0].trim() ?? "";
    if (!res.ok || !IMAGE_TYPES.has(type)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 5 * 1024 * 1024) return null;
    return { type: "image", source: { type: "base64", media_type: type as "image/jpeg", data: bytes.toString("base64") } };
  } catch {
    return null;
  }
}

const dailyEnv = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/**
 * Briefs a day: BRIEF_DAILY_LIMIT for paid accounts (default 50),
 * BRIEF_TRIAL_DAILY_LIMIT for every other account, the trial included (default 10).
 */
function briefLimit(user: SessionUser, paid: boolean): Limit {
  const max = paid ? dailyEnv("BRIEF_DAILY_LIMIT", 50) : dailyEnv("BRIEF_TRIAL_DAILY_LIMIT", 10);
  return { key: `brief:u:${user.id}`, max, windowSeconds: 86_400 };
}

/**
 * Briefs a day across every account (BRIEF_GLOBAL_DAILY_LIMIT, default 300),
 * so many accounts at once cannot run up the Anthropic bill. Each brief stops
 * at 8000 output tokens (a whole page's at 16000), so this caps the day's spend too.
 */
const globalLimit = (): Limit => ({ key: "brief:global", max: dailyEnv("BRIEF_GLOBAL_DAILY_LIMIT", 300), windowSeconds: 86_400 });

/** Null under the limits; over one, the 429 answer with Retry-After. */
async function limited(limits: Limit[], message: string): Promise<Response | null> {
  try {
    await hit(limits, message);
    return null;
  } catch (error) {
    if (error instanceof RateLimitError) {
      return Response.json({ error: error.message, code: error.code }, { status: 429, headers: { "retry-after": String(error.retryAfter) } });
    }
    throw error;
  }
}

const text = (body: string, source: "claude" | "template") =>
  new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "x-brief-source": source, "cache-control": "no-store" } });

/**
 * The page's blocks, in the order asked for, all of one page and one viewport (the first block's): a page brief
 * never mixes in a block from elsewhere. Null when the first is not found.
 */
async function pageBlocks(ids: string[], origin: string): Promise<Block[] | null> {
  const found = await Promise.all(ids.map((id) => findBlock(id, origin)));
  const first = found[0];
  if (!first) return null;
  return found.filter((b): b is Block => Boolean(b) && b!.pageUrl === first.pageUrl && b!.viewport === first.viewport && b!.host === first.host);
}

/** POST /api/brief · BriefRequest in, the brief out as streamed text/plain (Markdown). A whole page: { blockIds, target }, its blocks in page order. */
export async function POST(request: Request) {
  try {
    const { blockId, blockIds, target } = (await request.json().catch(() => ({}))) as { blockId?: unknown; blockIds?: unknown; target?: unknown };
    const page = Array.isArray(blockIds);
    const ids = page ? (blockIds as unknown[]) : [blockId];
    if (!isBriefTarget(target) || ids.length === 0 || ids.length > PAGE_BRIEF_MAX_BLOCKS || ids.some((id) => typeof id !== "string")) {
      return Response.json({ error: `Send { blockId, target } or { blockIds, target } (at most ${PAGE_BRIEF_MAX_BLOCKS} ids) with target claude-code, cursor or designer`, code: "INVALID" }, { status: 400 });
    }
    if (fromAnotherSite(request)) return Response.json({ error: "Write briefs from Blimp itself", code: "FORBIDDEN" }, { status: 403 });
    // Each brief is a paid Claude call, so it needs an account even with the plan gates off.
    const user = await userForRequest(request);
    if (!user) return planRequired(null, "Copy as brief");
    const access = accessOf(user);
    if (!can(access, "brief")) return planRequired(access, "Copy as brief");
    const origin = siteOrigin(new URL(request.url).origin);
    const blocks = page ? await pageBlocks(ids as string[], origin) : await findBlock(ids[0] as string, origin).then((b) => (b ? [b] : null));
    if (!blocks?.length) return Response.json({ error: page ? "Page not found" : "Block not found", code: "NOT_FOUND" }, { status: 404 });
    const block = blocks[0];
    if (!process.env.ANTHROPIC_API_KEY) return text(page ? templatePageBrief(blocks, target) : templateBrief(block, target), "template");

    // A daily cap per account, then one for the whole site.
    const over =
      (await limited([briefLimit(user, isPaid(user.plan))], "You've written the most briefs for today. More tomorrow.")) ??
      (await limited([globalLimit()], "Briefs are paused for today. Try again tomorrow."));
    if (over) return over;

    // A page: the first sections' screenshots, each after a line saying which section it is.
    let content: Anthropic.Beta.BetaContentBlockParam[];
    if (page) {
      const shots = await Promise.all(blocks.slice(0, PAGE_BRIEF_MAX_SHOTS).map((b) => screenshot(b, origin)));
      // Only an unbroken run from the top, so "sections 1 to n" stays true.
      const run = shots.findIndex((s) => !s) < 0 ? shots.length : shots.findIndex((s) => !s);
      content = [
        ...shots.slice(0, run).flatMap((image, i) => [{ type: "text" as const, text: `Section ${i + 1}:` }, image!]),
        { type: "text", text: briefPageUserText(blocks, target, run) },
      ];
    } else {
      const image = await screenshot(block, origin);
      content = [...(image ? [image] : []), { type: "text", text: briefUserText(block, target) }];
    }
    const client = new Anthropic();
    const stream = client.beta.messages.stream({
      model: MODEL,
      // A page has every section to cover, so twice a block's room.
      max_tokens: page ? 16000 : 8000,
      // A brief is careful writing, not deep reasoning: medium effort keeps the wait short.
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      // On a policy decline, re-run on Anthropic's recommended fallback model instead of failing.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: page ? BRIEF_PAGE_SYSTEM : BRIEF_SYSTEM,
      messages: [{ role: "user", content }],
    });

    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") controller.enqueue(encoder.encode(event.delta.text));
          }
          const final = await stream.finalMessage();
          if (final.stop_reason === "refusal") controller.enqueue(encoder.encode(`\n\n_Claude declined to write a brief for this ${page ? "page" : "block"}._`));
          if (final.stop_reason === "max_tokens") controller.enqueue(encoder.encode("\n\n_The brief was cut off at its length limit._"));
        } catch (error) {
          console.error(error);
          const reason = error instanceof Anthropic.RateLimitError ? "Too many briefs at once. Try again in a minute." : "The brief could not be finished. Try again.";
          controller.enqueue(encoder.encode(`\n\n_${reason}_`));
        } finally {
          controller.close();
        }
      },
      cancel() {
        stream.abort();
      },
    });
    return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "x-brief-source": "claude", "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
