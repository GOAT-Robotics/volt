import { route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { assertMember, loadElement } from "@/lib/library/access";
import { elementUsage } from "@/lib/library/actions";

export const runtime = "nodejs";

/** Where is this element used? (project versions whose document references it) */
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  assertMember(ctx);
  const { id } = await params;
  await loadElement(ctx, id);
  return elementUsage(ctx, id);
});
