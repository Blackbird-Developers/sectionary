// The A/B tests review at /review/ab (migrations 0043, 0049, 0051), on the app's database. Staff only: the page and the
// routes check before calling anything here. What it reads and writes is in server/ab-review-store.ts.
//
// Reviewers' pictures are kept in their own private bucket (AB_PICTURES_BUCKET, ops/aws/ab-pictures-setup.sh), never
// the public one of block pictures: staff see them through /api/reviews/ab/pictures/<id>, and the crawler's task reads
// them for ab-capture --asked.
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { hasDatabase } from "@/server/blocks";
import { database } from "@/server/db";
import { abAgainIn, abAnswerIn, abPictureFileIn, abPictureIn, abReviewListIn, abStartLaterIn, abUndoIn, type AbReviewer } from "@/server/ab-review-store";
import { AbReviewError, countsOf, type AbReviewCounts, type AbReviewList } from "@/lib/ab-review";

const EMPTY: AbReviewList = { stores: [], counts: countsOf([]) };

declare global {
  var blimpAbPictures: S3Client | undefined;
}

/** The private bucket of reviewers' pictures. */
export const AB_PICTURES_BUCKET = () => process.env.AB_PICTURES_BUCKET?.trim() || "sectionary-ab-pictures-944851228389";

function s3(): S3Client {
  globalThis.blimpAbPictures ??= new S3Client({ region: process.env.AB_PICTURES_REGION || process.env.AWS_REGION || "eu-west-1" });
  return globalThis.blimpAbPictures;
}

/** Every live test, store by store, with its answer. Sample mode (no database) has none. */
export const abReviewList = (): Promise<AbReviewList> => (hasDatabase() ? abReviewListIn(database()) : Promise.resolve(EMPTY));

/** How many tests each pile holds, for the Review home's tile. */
export const abReviewCounts = async (): Promise<AbReviewCounts> => (await abReviewList()).counts;

export const answerAbTest = (by: AbReviewer, input: Record<string, unknown>) => database().begin((tx) => abAnswerIn(tx, by, input));

export const undoAbAnswer = (by: AbReviewer, id: unknown) => database().begin((tx) => abUndoIn(tx, by, id));

/** Picture an answer again, now or later (migration 0051). */
export const againAbAnswer = (by: AbReviewer, input: { id: unknown; when: unknown }) => database().begin((tx) => abAgainIn(tx, by, input));

/** Start all: every answer left for later is queued now. */
export const startLaterAbAnswers = () => database().begin((tx) => abStartLaterIn(tx));

/** Keeps one picture: into the bucket, then written down. */
export const keepAbPicture = (by: AbReviewer, input: { testId: unknown; versionId: unknown; bytes: Uint8Array }) =>
  database().begin((tx) =>
    abPictureIn(tx, by, input, async (key, bytes, type) => {
      try {
        await s3().send(new PutObjectCommand({ Bucket: AB_PICTURES_BUCKET(), Key: key, Body: bytes, ContentType: type, ServerSideEncryption: "AES256" }));
      } catch (e) {
        console.error("[ab-review] could not keep a picture:", (e as Error).name);
        throw new AbReviewError("The picture could not be kept. Try again in a moment.", 503, "UNAVAILABLE");
      }
    }),
  );

/** One picture's bytes, for staff; null for no such picture. */
export async function abPicture(id: string): Promise<{ body: ReadableStream; type: string } | null> {
  const file = await abPictureFileIn(database(), id);
  if (!file) return null;
  const got = await s3().send(new GetObjectCommand({ Bucket: AB_PICTURES_BUCKET(), Key: file.key }));
  if (!got.Body) return null;
  return { body: got.Body.transformToWebStream(), type: file.type };
}
