/**
 * The connection with GOAT ERP. The ERP reads released drawings with their bill of materials, and sends back what it
 * knows about the parts: item code, stock, orders and cost. The ERP is not a person, so it does not sign in: it sends
 * the key of VOLT_ERP_KEY, which opens /api/erp and nothing else. Without a key the connection is off.
 */
import "server-only";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "./db";
import { HttpError } from "./session";
import { parseDoc } from "./versioning";
import { partsIndex } from "./parts";
import { audit } from "./audit";
import { buildBom, compactRefs } from "@/core/bom";
import { parseLength } from "@/core/harness";
import { partKey } from "@/core/parts";
import { cableDesignation } from "@/core/wiring";

const SHORTEST = 24;
/** versions the ERP may know: released now, or released once and replaced since */
const KNOWN = ["RELEASED", "SUPERSEDED", "OBSOLETE", "WITHDRAWN"];

const key = () => (process.env.VOLT_ERP_KEY ?? "").trim();
/** drawings of restricted projects stay in Volt unless the server says otherwise */
const restrictedToo = () => ["1", "true", "yes"].includes((process.env.VOLT_ERP_RESTRICTED ?? "").toLowerCase());
export const erpOn = () => key().length >= SHORTEST;

/** Throws unless the request carries the key. A browser never gets in: it sends an origin and cannot know the key. */
export function assertErp(req: Request) {
  if (!erpOn()) throw new HttpError(403, `The ERP connection is off. Set VOLT_ERP_KEY in Volt, ${SHORTEST} characters or more.`);
  const a = Buffer.from(req.headers.get("authorization") ?? ""), b = Buffer.from(`Bearer ${key()}`);
  if (req.headers.get("origin") || a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, "The key of the ERP connection is wrong.");
}

const FIELDS = {
  id: true, label: true, seq: true, status: true, summary: true, releasedAt: true, variantId: true, createdById: true,
  project: { select: { id: true, number: true, name: true, workspaceId: true, visibility: true, state: true } },
  variant: { select: { code: true, name: true, customer: true } },
} as const;
type Row = Awaited<ReturnType<typeof rowsOf>>[number];
const rowsOf = (where: object) => db.version.findMany({ where: { status: { in: KNOWN }, releasedAt: { not: null }, ...where }, orderBy: [{ projectId: "asc" }, { seq: "asc" }], select: FIELDS });

const about = (v: Row, by: string) => ({
  id: v.id,
  /** versions of one line follow each other; a customer variant is a line of its own */
  line: v.variantId ? `${v.project.id}:${v.variantId}` : v.project.id,
  project: v.project.id,
  project_name: v.project.name,
  code: v.project.number ?? "",
  number: v.seq,
  label: v.label,
  variant: v.variant ? v.variant.name : "",
  customer: v.variant?.customer ?? "",
  status: v.status.toLowerCase(),
  summary: v.summary,
  released_at: v.releasedAt!.getTime() / 1000,
  released_by: by,
  path: `/projects/${v.project.id}/v/${v.id}`,
});

async function releasers(ids: string[]) {
  const ev = await db.auditEvent.findMany({ where: { versionId: { in: ids }, type: "version.release" }, orderBy: { createdAt: "asc" }, select: { versionId: true, actor: { select: { name: true } } } });
  return new Map(ev.map((e) => [e.versionId, e.actor?.name ?? ""]));
}

/** Every released version of every project the ERP may see, and how many restricted projects were left out. */
export async function erpVersions() {
  const all = await rowsOf({});
  const seen = restrictedToo() ? all : all.filter((v) => v.project.visibility !== "RESTRICTED");
  const by = await releasers(seen.map((v) => v.id));
  return { versions: seen.map((v) => about(v, by.get(v.id) ?? "")), restricted: new Set(all.filter((v) => !seen.includes(v)).map((v) => v.project.id)).size };
}

/** One released version as a bill of materials. Every line has a key that stays the same from version to version. */
export async function erpVersion(id: string) {
  const [v] = await rowsOf({ id });
  if (!v) throw new HttpError(404, "Volt has no released version with this id.");
  if (v.project.visibility === "RESTRICTED" && !restrictedToo()) throw new HttpError(403, "This project is restricted in Volt, so it is not shared with the ERP.");
  const doc = parseDoc((await db.version.findUniqueOrThrow({ where: { id }, select: { doc: true } })).doc);
  const parts = await partsIndex(v.project.workspaceId);
  const bom = buildBom(doc, parts.size ? { parts } : {});
  const rows = bom.rows.map((r) => ({
    key: r.partNumber ? `pn:${partKey(r.partNumber)}` : `nm:${partKey(`${r.name} ${r.rating}`) || partKey(r.symbol)}`,
    kind: "part" as const,
    part_number: r.partNumber,
    manufacturer: r.manufacturer,
    name: r.name,
    rating: r.rating,
    supplier: r.supplier,
    supplier_part: r.part?.supplierPartNumber ?? "",
    price: r.part?.price ?? null,
    currency: r.part?.currency ?? "",
    approved: r.part ? r.part.status === "APPROVED" : null,
    qty: r.qty,
    unit: r.unit,
    refs: compactRefs(r.refs),
    location: r.location,
  }));
  // cables of one type are bought by the metre, so they are one line with their lengths added up
  const cables = new Map<string, { key: string; kind: "cable"; part_number: string; manufacturer: string; name: string; rating: string; supplier: string; supplier_part: string; price: null; currency: string; approved: null; qty: number; unit: string; refs: string; location: string; open: string[]; tags: string[] }>();
  for (const c of doc.cables ?? []) {
    const type = (c.type ?? "").trim(), name = type || `Cable ${cableDesignation(c)}`, k = `cb:${partKey(name)}`;
    const row = cables.get(k) ?? { key: k, kind: "cable" as const, part_number: type, manufacturer: "", name, rating: cableDesignation(c) + (c.shield ? ", shielded" : ""), supplier: "", supplier_part: "", price: null, currency: "", approved: null, qty: 0, unit: "m", refs: "", location: "", open: [], tags: [] };
    const m = parseLength(c.length, "cable");
    if (m === null) row.open.push(c.tag);
    else row.qty = Math.round((row.qty + m) * 1000) / 1000;
    row.tags.push(c.tag);
    cables.set(k, row);
  }
  const by = await releasers([id]);
  return {
    ...about(v, by.get(id) ?? ""),
    /** two lines with one key are the same part (another unit or manufacturer spelling); the ERP adds them up */
    rows: [...rows, ...[...cables.values()].map(({ tags, open, ...c }) => ({ ...c, refs: tags.join(", "), no_length: open }))],
    without_number: bom.missingPart,
  };
}

const num = z.number().finite().nullable().default(null);
export const ErpPartsBody = z.object({
  run: z.string().min(1).max(80),
  last: z.boolean().default(false),
  web: z.string().max(300).default(""),
  parts: z.array(z.object({
    key: z.string().min(4).max(200),
    code: z.string().max(120).default(""),
    name: z.string().max(400).default(""),
    path: z.string().max(200).default(""),
    unit: z.string().max(20).default(""),
    stock: num, coming: num, needed: num, cost: num,
    due: z.string().max(10).nullable().default(null),
  })).max(2000),
});

/** What the ERP knows about the parts of drawings. A list comes in parts with one `run`; what is in no part of a finished list is gone. */
export async function takeErpParts(b: z.infer<typeof ErpPartsBody>) {
  const at = new Date();
  await db.$transaction(async (tx) => {
    for (const p of b.parts) {
      const { key: id, ...rest } = p;
      const data = { ...rest, due: p.due, run: b.run, web: b.web, seenAt: at };
      await tx.erpPart.upsert({ where: { key: id }, update: data, create: { key: id, ...data } });
    }
    if (b.last) await tx.erpPart.deleteMany({ where: { run: { not: b.run } } });
  }, { timeout: 30_000 });
  return { taken: b.parts.length, parts: await db.erpPart.count() };
}

/** For the page "ERP stock". */
export async function erpParts() {
  const list = await db.erpPart.findMany({ orderBy: [{ name: "asc" }, { code: "asc" }] });
  return list.map((p) => ({ key: p.key, code: p.code, name: p.name, unit: p.unit, stock: p.stock, coming: p.coming, needed: p.needed, cost: p.cost, due: p.due, href: /^https?:\/\//.test(p.web) && p.path.startsWith("/") ? `${p.web}${p.path}` : null, seenAt: p.seenAt.toISOString() }));
}

/** The ERP says which product uses a version. It is written to the project's audit trail, once per product and version. */
export async function noteUse(id: string, product: string) {
  const [v] = await rowsOf({ id });
  if (!v) throw new HttpError(404, "Volt has no released version with this id.");
  const text = product.trim().slice(0, 200);
  const before = await db.auditEvent.findMany({ where: { versionId: id, type: "erp.linked" }, select: { data: true } });
  if (text && !before.some((e) => e.data?.includes(JSON.stringify(text)))) await audit({ workspaceId: v.project.workspaceId, projectId: v.project.id, versionId: id, actorId: null, type: "erp.linked", data: { label: v.label, product: text } });
  return { ok: true };
}

export const ErpCodesBody = z.object({
  web: z.string().max(300).default(""),
  codes: z.array(z.object({
    code: z.string().trim().min(2).max(20),
    name: z.string().trim().min(1).max(200),
    family: z.string().max(200).default(""),
    active: z.boolean().default(true),
    product: z.string().max(400).default(""),
    path: z.string().max(200).default(""),
  })).max(5000),
});

/** The product codes of the ERP, always the whole list. */
export async function takeErpCodes(b: z.infer<typeof ErpCodesBody>) {
  const at = new Date();
  const codes = [...new Map(b.codes.map((c) => [c.code.toUpperCase(), { ...c, code: c.code.toUpperCase() }])).values()];
  await db.$transaction([db.erpCode.deleteMany(), db.erpCode.createMany({ data: codes.map((c) => ({ ...c, web: b.web, seenAt: at })) })]);
  return { taken: codes.length };
}

/** For "New project": the product codes in use, and which of them have a project already. */
export async function erpCodes(workspaceId: string) {
  if (!erpOn()) return [];
  const list = await db.erpCode.findMany({ where: { active: true }, orderBy: { code: "asc" } });
  if (!list.length) return [];
  const taken = new Set((await db.project.findMany({ where: { workspaceId, number: { not: null } }, select: { number: true } })).map((p) => p.number!.toUpperCase()));
  return list.map((c) => ({ code: c.code, name: c.name, family: c.family, taken: taken.has(c.code) }));
}
