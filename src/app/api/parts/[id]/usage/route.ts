import { route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { partUsage } from "@/lib/parts";

export const runtime = "nodejs";

/** where a part is used: the newest version of each project */
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  return { usage: await partUsage(ctx, (await params).id) };
});
