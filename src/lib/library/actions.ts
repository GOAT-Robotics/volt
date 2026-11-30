/**
 * Things done to a library element besides editing it — duplicate, share, delete, where it is
 * used — shared by the web app's routes and the MCP server. `via`: how the action was made when
 * not in the web app (e.g. "mcp: <token name>"), kept in the audit log.
 */
import "server-only";
import { HttpError, type Ctx } from "@/lib/session";
import { db, J } from "@/lib/db";
import { audit } from "@/lib/audit";
import { parseElmt, serializeElmt } from "@/core/qet/elmt";
import { APPROVED_REV_KEY, publicMeta, publishToOrg, writableLibrary, type Access, type Visibility } from "./access";
import { createElementRecord } from "./store";
import { newUuid } from "./elmt-tools";

/** Duplicate into a library the caller may write to (default: their personal one) — new uuid, private draft. */
export async function duplicateElement(ctx: Ctx, a: Access, o: { name?: string; libraryId?: string } = {}, via?: string) {
  const el = a.el;
  const lib = await writableLibrary(ctx, o.libraryId);
  const name = o.name ?? `${el.name} (copy)`;
  // viewers without full access copy the revision they are allowed to see, not a pending draft
  let rev = el.revision;
  let content = el.content;
  let meta = el.meta;
  if (!a.full && a.viewerRevision && a.viewerRevision !== el.revision) {
    const r = await db.libraryElementRevision.findUnique({ where: { elementId_revision: { elementId: el.id, revision: a.viewerRevision } } });
    if (!r) throw new HttpError(404, "Revision not found");
    ((rev = r.revision), (content = r.content), (meta = r.meta || el.meta));
  }
  let uuid = newUuid();
  if (el.kind === "ELEMENT") {
    const def = parseElmt(content, { id: el.id });
    content = serializeElmt({ ...def, uuid, names: { ...def.names, en: name }, name });
  } else uuid = `block:${uuid}`;
  const copy = await createElementRecord({
    libraryId: lib.id,
    ownerId: ctx.user.id,
    kind: el.kind === "BLOCK" ? "BLOCK" : "ELEMENT",
    name,
    category: el.category,
    prefix: el.prefix,
    description: el.description,
    tags: J.parse<string[]>(el.tags, []),
    uuid,
    content,
    meta: { ...publicMeta(meta), derivedFrom: `${el.id}@${rev}` },
    license: el.license,
    attribution: el.attribution,
    source: el.source,
    note: `Duplicated from “${el.name}” rev ${rev}`,
  });
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.duplicate", data: { id: copy.id, from: el.id, name, ...(via ? { via } : {}) } });
  return { id: copy.id, revision: copy.revision, name, from: rev };
}

export async function deleteElement(ctx: Ctx, a: Access, via?: string) {
  if (!a.canManage) throw new HttpError(403, "Only the owner or an administrator can delete this element");
  await db.libraryElement.delete({ where: { id: a.el.id } });
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.delete", data: { id: a.el.id, name: a.el.name, kind: a.el.kind, revision: a.el.revision, ...(via ? { via } : {}) } });
}

/** Where is this element used? (project versions whose document references it; newest first, at most 50) */
export async function elementUsage(ctx: Ctx, id: string) {
  const rows = await db.version.findMany({
    where: { project: { workspaceId: ctx.workspace.id }, OR: [{ doc: { contains: `"libraryElementId":"${id}"` } }, { doc: { contains: `"blockId":"${id}"` } }] },
    select: { id: true, label: true, status: true, project: { select: { id: true, name: true } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return { count: rows.length, usages: rows.map((r) => ({ versionId: r.id, label: r.label, status: r.status, projectId: r.project.id, projectName: r.project.name })) };
}

/** Who an element is shared with. */
export async function sharingOf(id: string) {
  const el = await db.libraryElement.findUniqueOrThrow({ where: { id }, include: { shares: true } });
  const users = await db.user.findMany({ where: { id: { in: el.shares.map((s) => s.userId) } }, select: { id: true, name: true, email: true } });
  return {
    visibility: el.visibility,
    status: el.status,
    shares: el.shares
      .map((s) => {
        const u = users.find((x) => x.id === s.userId);
        return { userId: s.userId, name: u?.name ?? "Unknown user", email: u?.email ?? "", canEdit: s.canEdit };
      })
      .sort((x, y) => x.name.localeCompare(y.name)),
  };
}

export type ShareInput = { visibility?: Visibility; shares?: { userId?: string; email?: string; canEdit: boolean }[] };

/** Set visibility and / or the list of people an element is shared with (the list replaces the current one). */
export async function shareElement(ctx: Ctx, a: Access, b: ShareInput, via?: string) {
  if (!a.canManage) throw new HttpError(403, "Only the owner or an administrator can change sharing");
  const el = a.el;
  const id = el.id;
  const errors: string[] = [];

  if (b.shares) {
    // resolve users (by id or email) within the workspace
    const wanted = new Map<string, boolean>();
    for (const s of b.shares) {
      let uid = s.userId;
      if (!uid && s.email) {
        const u = await db.user.findUnique({ where: { email: s.email.toLowerCase() } });
        if (!u) {
          errors.push(`${s.email} has not signed in to Volt yet`);
          continue;
        }
        uid = u.id;
      }
      if (!uid || uid === el.ownerId) continue;
      const mem = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: ctx.workspace.id, userId: uid } } });
      if (!mem) {
        errors.push(`${s.email ?? uid} is not a member of this workspace`);
        continue;
      }
      wanted.set(uid, s.canEdit);
    }
    await db.$transaction([
      db.libraryShare.deleteMany({ where: { elementId: id, userId: { notIn: [...wanted.keys()] } } }),
      ...[...wanted].map(([userId, canEdit]) => db.libraryShare.upsert({ where: { elementId_userId: { elementId: id, userId } }, update: { canEdit }, create: { elementId: id, userId, canEdit } })),
    ]);
  }

  let status = el.status;
  if (b.visibility && b.visibility !== el.visibility) {
    if (b.visibility === "ORG") status = await publishToOrg(ctx, el);
    else {
      // leaving the organization: back to a personal draft
      const meta = J.parse<Record<string, unknown>>(el.meta, {});
      delete meta[APPROVED_REV_KEY];
      status = el.status === "DEPRECATED" ? "DEPRECATED" : "DRAFT";
      await db.libraryElement.update({ where: { id }, data: { visibility: b.visibility, status, approvedAt: null, approvedById: null, meta: JSON.stringify(meta) } });
    }
  } else if (!b.visibility && b.shares && b.shares.length && el.visibility === "PRIVATE") {
    await db.libraryElement.update({ where: { id }, data: { visibility: "SHARED" } });
  }
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.share", data: { id, name: el.name, visibility: b.visibility ?? el.visibility, shares: b.shares?.length ?? null, status, ...(via ? { via } : {}) } });
  return { ...(await sharingOf(id)), errors };
}
