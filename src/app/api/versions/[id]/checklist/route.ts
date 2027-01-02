import { route } from "@/lib/api";
import { apiCtx, HttpError } from "@/lib/session";
import { loadVersion } from "@/lib/versioning";
import { versionChecklist } from "@/lib/checklist";

export const runtime = "nodejs";

/** the release checklist of the saved drawing */
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  const a = await loadVersion(ctx, (await params).id);
  if (!a.can("project.view")) throw new HttpError(403, "No access");
  return versionChecklist(ctx, a.project, a.version.doc);
});
