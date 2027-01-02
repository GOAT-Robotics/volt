/**
 * Bringing changes from one version into another of the same project (core/merge): which versions can
 * be a source, the versions both have in common, what was merged and left out before, and the record of
 * a merge. The change itself is an ordinary edit of the working draft (the editor's or the MCP server's).
 */
import "server-only";
import { db, J } from "./db";
import { HttpError, type Ctx } from "./session";
import { audit } from "./audit";
import { clientDoc, docHash, loadVersion, parseDoc, type VersionAccess } from "./versioning";
import type { Doc } from "@/core/model";

type Node = { id: string; label: string; parentId: string | null; variantId: string | null; status: string; summary: string; seq: number; createdAt: Date };

async function versionsOf(projectId: string): Promise<Map<string, Node>> {
  const rows = await db.version.findMany({ where: { projectId }, select: { id: true, label: true, parentId: true, variantId: true, status: true, summary: true, seq: true, createdAt: true }, orderBy: { seq: "asc" } });
  return new Map(rows.map((r) => [r.id, r]));
}
function lineage(all: Map<string, Node>, id: string): string[] {
  const out: string[] = [];
  for (let v = all.get(id); v && !out.includes(v.id); v = v.parentId ? all.get(v.parentId) : undefined) out.push(v.id);
  return out;
}

const DEAD = ["REJECTED", "WITHDRAWN"];

export type MergeSource = { id: string; label: string; status: string; summary: string; line: string; createdAt: string; /** the newest version of the main line with changes this one does not have */ suggested: boolean; merged: boolean };

/** versions of other lines that a working version can take changes from */
export async function mergeSources(a: VersionAccess): Promise<{ sources: MergeSource[]; history: { from: string; applied: number; skipped: number; by: string; at: string }[] }> {
  const all = await versionsOf(a.project.id);
  const mine = lineage(all, a.version.id);
  const merges = await db.versionMerge.findMany({ where: { versionId: { in: mine } }, orderBy: { createdAt: "asc" } });
  const variants = new Map((await db.variant.findMany({ where: { projectId: a.project.id }, select: { id: true, code: true, name: true } })).map((v) => [v.id, `${v.code} — ${v.name}`]));
  const names = new Map((await db.user.findMany({ where: { id: { in: [...new Set(merges.map((m) => m.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const done = new Set(merges.map((m) => m.fromVersionId));
  const sources = [...all.values()]
    // not itself, not what it already contains, and something in common to compare with
    .filter((v) => !mine.includes(v.id) && !DEAD.includes(v.status) && lineage(all, v.id).some((x) => mine.includes(x)))
    .reverse()
    .map((v) => ({ id: v.id, label: v.label, status: v.status, summary: v.summary, line: v.variantId ? variants.get(v.variantId) ?? "Variant" : "Main line", createdAt: v.createdAt.toISOString(), suggested: false, merged: done.has(v.id) }));
  const best = sources.find((s) => s.line === "Main line" && !s.merged) ?? null;
  if (best) best.suggested = true;
  return { sources, history: merges.reverse().map((m) => ({ from: all.get(m.fromVersionId)?.label ?? "deleted version", applied: m.applied, skipped: J.parse<string[]>(m.skipped, []).length, by: names.get(m.createdById) ?? "", at: m.createdAt.toISOString() })) };
}

export type MergeInput = { bases: Doc[]; theirs: Doc; skipped: string[]; from: { id: string; label: string; status: string; /** what is compared: goes back with the record of the merge */ hash: string }; base: { id: string; label: string } };

/** everything a merge into `a` from another version of the project needs */
export async function mergeInput(ctx: Ctx, a: VersionAccess, fromId: string): Promise<MergeInput> {
  const from = await loadVersion(ctx, fromId);
  if (from.project.id !== a.project.id) throw new HttpError(400, "Changes can only come from a version of the same project");
  if (from.version.id === a.version.id) throw new HttpError(400, "Choose another version");
  if (!from.can("project.view")) throw new HttpError(403, "No access to that version");
  const all = await versionsOf(a.project.id);
  const mine = lineage(all, a.version.id), theirs = lineage(all, fromId);
  if (mine.includes(fromId)) throw new HttpError(409, `This version was started from v${from.version.label} — it already has its changes`);
  const root = mine.find((x) => theirs.includes(x));
  if (!root) throw new HttpError(409, "These versions have no version in common to compare with");
  // versions merged before that the source builds on (or is): the newer common ground
  const merges = await db.versionMerge.findMany({ where: { versionId: { in: mine } }, orderBy: { createdAt: "asc" } });
  const before = merges.filter((m) => theirs.includes(m.fromVersionId) && m.fromVersionId !== root);
  const docs = new Map((await db.version.findMany({ where: { id: { in: [root, ...before.map((m) => m.fromVersionId)] } }, select: { id: true, doc: true } })).map((v) => [v.id, clientDoc(parseDoc(v.doc))]));
  // only as it was when it was merged: a draft that moved on since would hide its later changes
  const usable = [...new Set(before.filter((m) => docs.has(m.fromVersionId) && docHash(docs.get(m.fromVersionId)!) === m.fromHash).map((m) => m.fromVersionId))].sort((x, y) => (all.get(x)?.seq ?? 0) - (all.get(y)?.seq ?? 0));
  const source = clientDoc(parseDoc(from.version.doc));
  return {
    bases: [root, ...usable].map((x) => docs.get(x)!),
    theirs: source,
    skipped: [...new Set(merges.flatMap((m) => J.parse<string[]>(m.skipped, [])))],
    from: { id: fromId, label: from.version.label, status: from.version.status, hash: docHash(source) },
    base: { id: root, label: all.get(root)!.label },
  };
}

/** Record a merge that was applied to a working version. */
export async function recordMerge(ctx: Ctx, a: VersionAccess, b: { fromVersionId: string; fromHash: string; applied: number; skipped: string[] }, opts: { via?: string } = {}) {
  const from = await db.version.findUnique({ where: { id: b.fromVersionId }, select: { id: true, label: true, projectId: true } });
  if (!from || from.projectId !== a.project.id) throw new HttpError(404, "Version not found");
  if (!a.can("project.edit")) throw new HttpError(403, "You cannot change this version");
  await db.versionMerge.create({ data: { projectId: a.project.id, versionId: a.version.id, fromVersionId: from.id, fromHash: b.fromHash, applied: b.applied, skipped: JSON.stringify(b.skipped.slice(0, 5000)), createdById: ctx.user.id } });
  await audit({ workspaceId: a.project.workspaceId, projectId: a.project.id, versionId: a.version.id, actorId: ctx.user.id, type: "version.merge", data: { label: a.version.label, from: from.label, applied: b.applied, skipped: b.skipped.length, ...(opts.via ? { via: opts.via } : {}) } });
  return { ok: true };
}
