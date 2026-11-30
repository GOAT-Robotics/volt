import { z } from "zod";
import { route, body } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { assertMember, loadElement } from "@/lib/library/access";
import { duplicateElement } from "@/lib/library/actions";

export const runtime = "nodejs";

/** Duplicate into the caller's personal library (new uuid, private draft). */
export const POST = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  assertMember(ctx);
  const { id } = await params;
  const a = await loadElement(ctx, id);
  const b = await body(req, z.object({ name: z.string().trim().min(1).max(200).optional(), libraryId: z.string().optional() }).default({}));
  const copy = await duplicateElement(ctx, a, b);
  return { id: copy.id, revision: copy.revision };
});
