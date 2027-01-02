/**
 * The organization's parts list (core/parts): one record per purchased part. Everyone in the
 * organization reads it; people who may publish library components add and change parts; only library
 * approvers approve them, make them obsolete or change an approved one.
 */
import "server-only";
import { z } from "zod";
import { db, J } from "./db";
import { can, HttpError, type Ctx } from "./session";
import { audit } from "./audit";
import { projectScope } from "./access";
import { parseDoc } from "./versioning";
import { buildBom } from "@/core/bom";
import { groupUses, matchPart, partIndex, partKey, type Part, type PartGroup, type PartIndex, type PartStatus, type PartUse } from "@/core/parts";

type Row = Awaited<ReturnType<typeof db.part.findFirstOrThrow>>;
export const partDto = (r: Row): Part => ({
  id: r.id,
  partNumber: r.partNumber,
  manufacturer: r.manufacturer,
  name: r.name,
  category: r.category,
  rating: r.rating,
  supplier: r.supplier,
  supplierPartNumber: r.supplierPartNumber,
  unit: r.unit,
  price: r.price,
  currency: r.currency,
  loadA: r.loadA,
  termination: r.termination,
  url: r.url,
  notes: r.notes,
  aliases: J.parse<string[]>(r.aliases, []),
  status: r.status as PartStatus,
});

/** members of the organization see the list; external partners do not */
export const mayReadParts = (ctx: Ctx) => !ctx.user.external && can(ctx, "library.view");
export const mayEditParts = (ctx: Ctx) => mayReadParts(ctx) && (can(ctx, "library.publish") || can(ctx, "library.approve"));
export const mayApproveParts = (ctx: Ctx) => mayReadParts(ctx) && can(ctx, "library.approve");

export async function listParts(workspaceId: string): Promise<Part[]> {
  return (await db.part.findMany({ where: { workspaceId }, orderBy: [{ category: "asc" }, { partNumber: "asc" }] })).map(partDto);
}
/** the whole list, for Volt's own checks */
export const partsIndex = async (workspaceId: string): Promise<PartIndex> => partIndex(await listParts(workspaceId));
/** the list for reports and files a person gets: nothing (no prices, no suppliers) for people who do not see it */
export async function partsFor(ctx: Ctx, workspaceId: string): Promise<PartIndex | undefined> {
  if (!mayReadParts(ctx)) return undefined;
  const list = await listParts(workspaceId);
  return list.length ? partIndex(list) : undefined;
}

const str = (max: number) => z.string().trim().max(max).default("");
export const PartBody = z.object({
  partNumber: z.string().trim().min(1, "Part number is required").max(200),
  manufacturer: str(200),
  name: str(300),
  category: str(120),
  rating: str(300),
  supplier: str(200),
  supplierPartNumber: str(200),
  unit: z.string().trim().max(20).default("pcs"),
  price: z.number().finite().min(0).max(1e9).nullable().default(null),
  currency: z.string().trim().max(8).default(""),
  loadA: z.number().finite().min(0).max(10_000).nullable().default(null),
  termination: str(200),
  url: z.string().trim().max(1000).refine((u) => !u || /^https?:\/\//i.test(u), "Use an http(s) address").default(""),
  notes: str(4000),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  status: z.enum(["DRAFT", "APPROVED", "OBSOLETE"]).default("DRAFT"),
});
export type PartInput = z.infer<typeof PartBody>;
/** a change of some fields: only what was sent (the defaults of PartBody must not blank the others) */
export const PartPatch = z.record(z.string(), z.unknown()).transform((raw, ctx): Partial<PartInput> => {
  const parsed = PartBody.partial().safeParse(raw);
  if (!parsed.success) {
    for (const i of parsed.error.issues) ctx.addIssue({ code: "custom", message: i.message, path: i.path });
    return z.NEVER;
  }
  return Object.fromEntries(Object.entries(parsed.data).filter(([k]) => raw[k] !== undefined));
});

/** a number or alias must lead to one part only */
async function assertFree(workspaceId: string, b: PartInput, selfId?: string) {
  const own = partKey(b.partNumber);
  if (!own) throw new HttpError(400, "The part number needs letters or digits");
  const index = partIndex((await listParts(workspaceId)).filter((p) => p.id !== selfId));
  for (const text of [b.partNumber, ...b.aliases]) {
    const hit = index.get(partKey(text));
    if (hit) throw new HttpError(409, `“${text}” already belongs to ${[hit.manufacturer, hit.partNumber].filter(Boolean).join(" ")} — add spellings there instead of a second part`, "PART_EXISTS");
  }
  return own;
}
const clean = (b: PartInput) => {
  const seen = new Set([partKey(b.partNumber)]);
  return b.aliases.filter((a) => partKey(a) && !seen.has(partKey(a)) && seen.add(partKey(a)));
};

export async function createPart(ctx: Ctx, b: PartInput, opts: { via?: string } = {}): Promise<Part> {
  if (!mayEditParts(ctx)) throw new HttpError(403, "Adding parts needs the permission to publish library components");
  if (b.status !== "DRAFT" && !mayApproveParts(ctx)) throw new HttpError(403, "Only library approvers approve parts — save it as a draft");
  const key = await assertFree(ctx.workspace.id, b);
  const r = await db.part.create({
    data: { ...b, key, aliases: JSON.stringify(clean(b)), workspaceId: ctx.workspace.id, createdById: ctx.user.id, ...(b.status === "APPROVED" ? { approvedById: ctx.user.id, approvedAt: new Date() } : {}) },
  });
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "part.create", data: { id: r.id, partNumber: r.partNumber, manufacturer: r.manufacturer, status: r.status, ...(opts.via ? { via: opts.via } : {}) } });
  return partDto(r);
}

async function loadPart(ctx: Ctx, id: string) {
  const r = await db.part.findUnique({ where: { id } });
  if (!r || r.workspaceId !== ctx.workspace.id || !mayReadParts(ctx)) throw new HttpError(404, "Part not found");
  return r;
}

export async function updatePart(ctx: Ctx, id: string, patch: Partial<PartInput>, opts: { via?: string } = {}): Promise<Part> {
  const r = await loadPart(ctx, id);
  if (!mayEditParts(ctx)) throw new HttpError(403, "Changing parts needs the permission to publish library components");
  const cur = partDto(r);
  const { id: _id, ...rest } = cur;
  const b = PartBody.parse({ ...rest, ...patch });
  const approver = mayApproveParts(ctx);
  if (!approver && b.status !== cur.status) throw new HttpError(403, "Only library approvers approve parts or make them obsolete");
  if (!approver && cur.status === "APPROVED") {
    // new spellings may be added by anyone who edits parts; what purchasing relies on is the approver's
    const { aliases: _a, notes: _n, status: _s, ...now } = b;
    const { aliases: _a2, notes: _n2, status: _s2, ...was } = rest;
    if (JSON.stringify(now) !== JSON.stringify(was)) throw new HttpError(403, "This part is approved — a library approver changes it (you can add other spellings and notes)");
  }
  const key = await assertFree(ctx.workspace.id, b, id);
  const approving = b.status === "APPROVED" && cur.status !== "APPROVED";
  const u = await db.part.update({ where: { id }, data: { ...b, key, aliases: JSON.stringify(clean(b)), ...(approving ? { approvedById: ctx.user.id, approvedAt: new Date() } : b.status !== "APPROVED" ? { approvedById: null, approvedAt: null } : {}) } });
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "part.update", data: { id, partNumber: u.partNumber, manufacturer: u.manufacturer, status: u.status, ...(opts.via ? { via: opts.via } : {}) } });
  return partDto(u);
}

export async function deletePart(ctx: Ctx, id: string) {
  const r = await loadPart(ctx, id);
  if (!mayApproveParts(ctx) && !(r.createdById === ctx.user.id && r.status === "DRAFT" && mayEditParts(ctx))) throw new HttpError(403, "Only library approvers delete parts (or you, your own draft)");
  await db.part.delete({ where: { id } });
  await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "part.delete", data: { id, partNumber: r.partNumber, manufacturer: r.manufacturer } });
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Parts in drawings                                                    */
/* ------------------------------------------------------------------ */

/** the parts of the newest main-line version of every active project the person sees */
async function usesInDrawings(ctx: Ctx): Promise<(PartUse & { projectId: string; versionId: string; label: string })[]> {
  const projects = await db.project.findMany({ where: { AND: [projectScope(ctx), { state: "ACTIVE", workspaceId: ctx.workspace.id }] }, select: { id: true, name: true, number: true }, orderBy: { updatedAt: "desc" }, take: 300 });
  const out: (PartUse & { projectId: string; versionId: string; label: string })[] = [];
  for (const p of projects) {
    const v = await db.version.findFirst({ where: { projectId: p.id, variantId: null }, orderBy: { seq: "desc" }, select: { id: true, label: true, doc: true } });
    if (!v) continue;
    let rows: ReturnType<typeof buildBom>["rows"] = [];
    try {
      rows = buildBom(parseDoc(v.doc)).rows;
    } catch (e) {
      console.error("[parts] cannot read the parts of", p.name, (e as Error).message);
    }
    for (const r of rows)
      if (r.partNumber) out.push({ partNumber: r.partNumber, manufacturer: r.manufacturer, name: r.name, rating: r.rating, supplier: r.supplier, project: p.number ? `${p.number} ${p.name}` : p.name, qty: r.qty, projectId: p.id, versionId: v.id, label: v.label });
  }
  return out;
}

/** part numbers in drawings that the parts list does not know yet, grouped into parts */
export async function partsToAdd(ctx: Ctx): Promise<{ groups: PartGroup[]; projects: number; listed: number }> {
  if (!mayReadParts(ctx)) throw new HttpError(403, "The parts list is for members of the organization");
  const index = await partsIndex(ctx.workspace.id);
  const uses = await usesInDrawings(ctx);
  const fresh = uses.filter((u) => !matchPart(index, u.partNumber));
  return { groups: groupUses(fresh), projects: new Set(uses.map((u) => u.projectId)).size, listed: uses.length - fresh.length };
}

/** where a part is used: newest version of each project */
export async function partUsage(ctx: Ctx, id: string) {
  const part = partDto(await loadPart(ctx, id));
  const index = partIndex([part]);
  const by = new Map<string, { projectId: string; versionId: string; project: string; label: string; qty: number; spellings: Set<string> }>();
  for (const u of await usesInDrawings(ctx)) {
    if (!matchPart(index, u.partNumber)) continue;
    const e = by.get(u.projectId) ?? { projectId: u.projectId, versionId: u.versionId, project: u.project, label: u.label, qty: 0, spellings: new Set<string>() };
    e.qty += u.qty;
    e.spellings.add(u.partNumber);
    by.set(u.projectId, e);
  }
  return [...by.values()].map((e) => ({ ...e, spellings: [...e.spellings] }));
}
