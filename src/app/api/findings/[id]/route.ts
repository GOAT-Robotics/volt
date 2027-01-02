import { route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { withdrawFinding } from "@/lib/findings";

export const runtime = "nodejs";

/** withdraw an acceptance: the checks report the finding again */
export const DELETE = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  return withdrawFinding(ctx, (await params).id);
});
