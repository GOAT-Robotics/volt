import { z } from "zod";
import { body, route } from "@/lib/api";
import { apiCtx, HttpError } from "@/lib/session";
import { loadVersion } from "@/lib/versioning";
import { acceptedFindings, acceptFindings, mayAccept } from "@/lib/findings";

export const runtime = "nodejs";

/** accepted check findings of the version's project */
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const a = await loadVersion(ctx, id, { withDoc: false });
  if (!a.can("project.view")) throw new HttpError(403, "No access");
  return { accepted: await acceptedFindings(a.project.id), canAccept: mayAccept(a) };
});

const Body = z.object({
  keys: z.array(z.string().min(1).max(2000)).max(500).optional(),
  commentIds: z.array(z.string().min(1)).max(500).optional(),
  reason: z.string().trim().min(3, "Say why this is intended").max(2000),
});

export const POST = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  return acceptFindings(ctx, id, await body(req, Body));
});
