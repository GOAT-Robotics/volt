import { body, route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { createPart, listParts, mayApproveParts, mayEditParts, mayReadParts, PartBody } from "@/lib/parts";

export const runtime = "nodejs";

/** the organization's parts list (empty for people outside the organization) */
export const GET = route(async () => {
  const ctx = await apiCtx();
  if (!mayReadParts(ctx)) return { parts: [], canEdit: false, canApprove: false };
  return { parts: await listParts(ctx.workspace.id), canEdit: mayEditParts(ctx), canApprove: mayApproveParts(ctx) };
});

export const POST = route(async (req) => {
  const ctx = await apiCtx();
  return { part: await createPart(ctx, await body(req, PartBody)) };
});
