/** Current revision and status of library elements, as one person sees them (null = missing or not visible). */
import "server-only";
import { db } from "../db";
import type { Ctx } from "../session";
import { accessFor } from "./access";

export type LibStatus = Record<string, { revision: number; status: string } | null>;

export async function libraryStatus(ctx: Ctx, wanted: string[]): Promise<LibStatus> {
  const ids = [...new Set(wanted)].slice(0, 1000);
  const rows = ids.length ? await db.libraryElement.findMany({ where: { id: { in: ids } }, include: { library: true, shares: { select: { userId: true, canEdit: true } } }, omit: { content: true } }) : [];
  const items: LibStatus = {};
  for (const id of ids) items[id] = null;
  for (const r of rows) {
    const a = accessFor(ctx, { ...r, content: "" });
    if (!a.canView) continue;
    const pinned = a.viewerRevision !== r.revision;
    items[r.id] = { revision: a.viewerRevision, status: pinned ? "APPROVED" : r.status };
  }
  return items;
}
