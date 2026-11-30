import { z } from "zod";
import { route, body } from "@/lib/api";
import { apiCtx, HttpError } from "@/lib/session";
import { assertMember, loadElement } from "@/lib/library/access";
import { shareElement, sharingOf } from "@/lib/library/actions";

export const runtime = "nodejs";

export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  assertMember(ctx);
  const { id } = await params;
  const a = await loadElement(ctx, id);
  if (!a.full) throw new HttpError(403, "Only the owner and collaborators can see sharing");
  return { ...(await sharingOf(id)), canManage: a.canManage };
});

const Put = z.object({
  visibility: z.enum(["PRIVATE", "SHARED", "ORG"]).optional(),
  shares: z.array(z.object({ userId: z.string().optional(), email: z.string().email().optional(), canEdit: z.boolean().default(false) })).max(500).optional(),
});

export const PUT = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  assertMember(ctx);
  const { id } = await params;
  const a = await loadElement(ctx, id);
  if (!a.canManage) throw new HttpError(403, "Only the owner or an administrator can change sharing");
  return shareElement(ctx, a, await body(req, Put));
});
