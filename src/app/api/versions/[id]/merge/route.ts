import { z } from "zod";
import { body, route } from "@/lib/api";
import { apiCtx, HttpError } from "@/lib/session";
import { assertEditable, loadVersion } from "@/lib/versioning";
import { mergeInput, mergeSources, recordMerge } from "@/lib/merges";

export const runtime = "nodejs";

/** without `from`: the versions changes can come from; with it: the drawings to compare */
export const GET = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const from = new URL(req.url).searchParams.get("from");
  const a = await loadVersion(ctx, id, { withDoc: false });
  if (!a.can("project.view")) throw new HttpError(403, "No access");
  return from ? mergeInput(ctx, a, from) : mergeSources(a);
});

const Body = z.object({ fromVersionId: z.string().min(1), fromHash: z.string().max(100), applied: z.number().int().min(0).max(100_000), skipped: z.array(z.string().max(300)).max(5000) });

/** record a merge the editor applied */
export const POST = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const b = await body(req, Body);
  const a = await loadVersion(ctx, id, { withDoc: false });
  assertEditable(a);
  return recordMerge(ctx, a, b);
});
