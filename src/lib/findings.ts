/**
 * Accepted check findings (core/findings) of a project: reading them, accepting one with a reason,
 * withdrawing one. Shared by the REST routes, the AI reviewer, the release checklist and the MCP server.
 *
 * An acceptance is a decision on the record: who, when, on which version and why. It is not part of the
 * drawing, so it can be made while a version is in review, and approvers see the list before they sign.
 */
import "server-only";
import { db } from "./db";
import { HttpError, loadProject, type Ctx } from "./session";
import { audit } from "./audit";
import { loadVersion, parseDoc, type VersionAccess } from "./versioning";
import { partsIndex } from "./parts";
import { libraryStatus } from "./library/status";
import { closeThreads, OPEN_FOR_COMMENTS } from "./comment-actions";
import { runChecks, type AcceptedFinding, type Finding } from "@/core/findings";

export type FindingRef = Pick<Finding, "key" | "code" | "level" | "message">;

export async function acceptedFindings(projectId: string): Promise<AcceptedFinding[]> {
  const rows = await db.acceptedFinding.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });
  if (!rows.length) return [];
  const users = new Map((await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const vids = [...new Set(rows.map((r) => r.versionId).filter((x): x is string => !!x))];
  const versions = new Map((await db.version.findMany({ where: { id: { in: vids } }, select: { id: true, label: true } })).map((v) => [v.id, v.label]));
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    code: r.code,
    level: r.level,
    message: r.message,
    reason: r.reason,
    by: users.get(r.createdById) ?? "Unknown",
    at: r.createdAt.toISOString(),
    version: (r.versionId && versions.get(r.versionId)) || null,
  }));
}

/** people who draw and people who approve may decide that a finding is intended */
export const mayAccept = (a: Pick<VersionAccess, "can">) => a.can("project.edit") || a.can("review.approve");

/**
 * Accept findings of a version. `keys` are looked up in the checks of the saved drawing, so what is
 * recorded is what Volt found, not what a client says; `commentIds` accepts what AI reviewer comments
 * are about. Open AI reviewer threads about the same finding are closed as won't fix with the reason.
 */
export async function acceptFindings(ctx: Ctx, versionId: string, b: { keys?: string[]; commentIds?: string[]; reason: string }, opts: { via?: string } = {}) {
  const reason = b.reason.trim();
  if (reason.length < 3) throw new HttpError(400, "Say why this is intended — approvers read the reason");
  const a = await loadVersion(ctx, versionId);
  if (!mayAccept(a)) throw new HttpError(403, "Accepting findings needs permission to edit or approve this project");
  const found = new Map<string, FindingRef>();
  if (b.keys?.length) {
    const doc = parseDoc(a.version.doc);
    // findings about the library only exist with the state of the library
    const library = b.keys.some((k) => k.startsWith("lib.")) ? await libraryStatus(ctx, Object.values(doc.defs).map((d) => d.source?.libraryElementId).filter((x): x is string => !!x)) : undefined;
    for (const f of runChecks(doc, { validate: { library }, parts: await partsIndex(a.project.workspaceId) })) found.set(f.key, f);
  }
  const pick: FindingRef[] = [];
  for (const k of new Set(b.keys ?? [])) {
    const f = found.get(k);
    if (!f) throw new HttpError(409, "This finding is no longer in the saved drawing — run the checks again");
    pick.push(f);
  }
  if (b.commentIds?.length) {
    const rows = await db.comment.findMany({ where: { id: { in: b.commentIds }, versionId, finding: { not: null } }, select: { finding: true } });
    for (const r of rows) {
      const f = JSON.parse(r.finding!) as FindingRef;
      if (f?.key && !pick.some((x) => x.key === f.key)) pick.push(f);
    }
    if (!rows.length) throw new HttpError(400, "These comments are not about a check — resolve them instead");
  }
  if (!pick.length) throw new HttpError(400, "Nothing to accept");
  for (const f of pick) {
    const data = { code: f.code, level: f.level, message: f.message.slice(0, 2000), reason: reason.slice(0, 2000), versionId, createdById: ctx.user.id };
    await db.acceptedFinding.upsert({ where: { projectId_key: { projectId: a.project.id, key: f.key } }, create: { projectId: a.project.id, key: f.key, ...data }, update: { ...data, createdAt: new Date() } });
  }
  await audit({ workspaceId: a.project.workspaceId, projectId: a.project.id, versionId, actorId: ctx.user.id, type: "finding.accept", data: { label: a.version.label, count: pick.length, message: pick[0].message.slice(0, 200), reason: reason.slice(0, 500), ...(opts.via ? { via: opts.via } : {}) } });
  // the AI reviewer's threads about them have their answer
  let closed = 0;
  if (OPEN_FOR_COMMENTS.includes(a.version.status)) {
    const keys = new Set(pick.map((f) => f.key));
    const threads = await db.comment.findMany({ where: { versionId, parentId: null, status: { in: ["OPEN", "REOPENED"] }, finding: { not: null }, author: { isBot: true } }, select: { id: true, finding: true } });
    const ids = threads.filter((t) => keys.has((JSON.parse(t.finding!) as FindingRef).key)).map((t) => t.id);
    if (ids.length) closed = (await closeThreads(ctx, versionId, { ids }, "REJECTED", `Accepted as intended: ${reason}`)).closed;
  }
  return { accepted: pick.length, closed };
}

export async function withdrawFinding(ctx: Ctx, id: string, opts: { via?: string } = {}) {
  const row = await db.acceptedFinding.findUnique({ where: { id } });
  if (!row) throw new HttpError(404, "Accepted finding not found");
  const { project, can } = await loadProject(ctx, row.projectId);
  if (!can("project.edit") && !can("review.approve")) throw new HttpError(403, "You cannot change accepted findings in this project");
  await db.acceptedFinding.delete({ where: { id } });
  await audit({ workspaceId: project.workspaceId, projectId: project.id, versionId: row.versionId, actorId: ctx.user.id, type: "finding.withdraw", data: { message: row.message.slice(0, 200), reason: row.reason.slice(0, 500), ...(opts.via ? { via: opts.via } : {}) } });
  return { ok: true };
}
