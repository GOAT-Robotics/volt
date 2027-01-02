import { route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { libraryStatus } from "@/lib/library/status";

export const runtime = "nodejs";

/** GET ?ids=a,b → { items: Record<id, { revision, status } | null> } (null = missing or not visible) */
export const GET = route(async (req) => {
  const ctx = await apiCtx();
  return { items: await libraryStatus(ctx, (new URL(req.url).searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean)) };
});
