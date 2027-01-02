import { body, route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { deletePart, PartPatch, updatePart } from "@/lib/parts";

export const runtime = "nodejs";

export const PATCH = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  return { part: await updatePart(ctx, id, await body(req, PartPatch)) };
});

export const DELETE = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  return deletePart(ctx, (await params).id);
});
