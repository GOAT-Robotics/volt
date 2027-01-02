/** The release checklist of a version (core/checklist) with the workspace's rules, accepted findings and parts list. */
import "server-only";
import type { Ctx } from "./session";
import { acceptedFindings } from "./findings";
import { partsIndex } from "./parts";
import { parseDoc } from "./versioning";
import type { Doc } from "@/core/model";
import { releaseChecklist, type Checklist } from "@/core/checklist";

export async function versionChecklist(ctx: Pick<Ctx, "settings">, project: { id: string; workspaceId: string }, doc: Doc | string): Promise<Checklist> {
  const [accepted, parts] = await Promise.all([acceptedFindings(project.id), partsIndex(project.workspaceId)]);
  return releaseChecklist(typeof doc === "string" ? parseDoc(doc) : doc, ctx.settings.releaseChecks, { accepted, parts });
}

/** one line per open point, for messages */
export const checklistText = (c: Checklist) => c.items.filter((i) => !i.ok).map((i) => `${i.mode === "block" ? "MISSING" : "Note"}: ${i.text}${i.examples.length ? ` — ${i.examples.slice(0, 4).join("; ")}${i.count > 4 ? " …" : ""}` : ""}`);
