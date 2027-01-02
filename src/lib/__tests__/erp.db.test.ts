/** The connection with GOAT ERP against a real (temporary) SQLite database: the key, what is shared, the BoM and the stock list. */
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Doc } from "@/core/model";
import { newDoc } from "@/core/doc";
import { newElement } from "@/core/ops";
import { twoPin } from "@/core/__tests__/helpers";

const dir = mkdtempSync(path.join(tmpdir(), "volt-erp-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;
const KEY = "e".repeat(32);
vi.mock("@/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: () => undefined }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: () => undefined }));

let db: typeof import("@/lib/db").db, erp: typeof import("@/lib/erp");
let list: { GET: (r: Request, c: never) => Promise<Response> };
const ids: Record<string, string> = {};
const req = (headers: Record<string, string> = {}) => new Request("http://volt.test/api/erp/versions", { headers });
const auth = { authorization: `Bearer ${KEY}` };

function drawing(): Doc {
  const d = newDoc("Robot"), p = d.pages[0];
  const add = (name: string, x: number, info: Record<string, string>) => { newElement(d, p, twoPin(name, { name }), { x, y: 105 }).info = info; };
  add("fuse", 105, { label: "F1", rating: "40 A", manufacturer_reference: "5SX 40", manufacturer: "Siemens" });
  add("fuse", 205, { label: "F2", rating: "40 A", manufacturer_reference: "5SX-40", manufacturer: "Siemens" });
  add("lamp", 305, { label: "H1" });
  const cable = (id: string, tag: string, type: string, length?: string) => ({ id, tag, type, cores: [], length });
  d.cables = [cable("c1", "W1", "OLFLEX 110 4G1.5", "1.5 m"), cable("c2", "W2", "OLFLEX 110 4G1.5", "850 mm"), cable("c3", "W3", "OLFLEX 110 4G1.5")];
  return d;
}

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "ignore" });
  db = (await import("@/lib/db")).db;
  erp = await import("@/lib/erp");
  list = (await import("@/app/api/erp/versions/route")) as never;
  const ws = await db.workspace.create({ data: { slug: "default", name: "W", settings: "{}" } });
  const u = await db.user.create({ data: { email: "d@x.test", name: "Dev" } });
  await db.part.create({ data: { workspaceId: ws.id, key: "5SX40", partNumber: "5SX40", manufacturer: "Siemens", name: "Fuse 40 A", supplierPartNumber: "S-40", price: 90, currency: "INR", status: "APPROVED", createdById: u.id } });
  const project = async (name: string, extra = {}) => (await db.project.create({ data: { workspaceId: ws.id, name, number: name, createdById: u.id, ...extra } })).id;
  const version = async (projectId: string, seq: number, status: string, extra = {}) => (await db.version.create({ data: { projectId, seq, label: String(seq), status, summary: "s", doc: JSON.stringify(drawing()), createdById: u.id, ...(status === "DRAFT" ? {} : { releasedAt: new Date(1.7e12 + seq) }), ...extra } })).id;
  const a = await project("GT-1"), b = await project("SECRET", { visibility: "RESTRICTED" });
  ids.old = await version(a, 1, "SUPERSEDED");
  ids.now = await version(a, 2, "RELEASED");
  ids.draft = await version(a, 3, "DRAFT");
  const variant = await db.variant.create({ data: { projectId: a, code: "ACME", name: "For ACME", customer: "ACME", baseVersionId: ids.now, baseLabel: "2", createdById: u.id } });
  ids.variant = await version(a, 4, "RELEASED", { variantId: variant.id });
  ids.secret = await version(b, 1, "RELEASED");
  await db.auditEvent.create({ data: { workspaceId: ws.id, projectId: a, versionId: ids.now, actorId: u.id, type: "version.release" } });
}, 120_000);
describe("product codes", () => {
  it("come from the ERP as a whole list, and show which have a project", async () => {
    const { PUT } = await import("@/app/api/erp/codes/route");
    const put = (body: unknown, headers: Record<string, string> = auth) => PUT(new Request("http://volt.test/api/erp/codes", { method: "PUT", headers, body: JSON.stringify(body) }), {} as never);
    process.env.VOLT_ERP_KEY = KEY;
    expect((await put({ codes: [] }, {})).status).toBe(401);
    expect((await put({ codes: [{ code: "MR01" }] })).status).toBe(400);
    const c = (code: string, more = {}) => ({ code, name: `Robot ${code}`, family: "AMR", ...more });
    expect((await put({ web: "https://erp.test", codes: [c("MR01"), c("gt-1"), c("MR03", { active: false })] })).status).toBe(200);
    const ws = (await db.workspace.findFirstOrThrow()).id;
    expect((await erp.erpCodes(ws)).map((x) => [x.code, x.taken])).toEqual([["GT-1", true], ["MR01", false]]);
    await put({ codes: [c("MR02")] });
    expect((await erp.erpCodes(ws)).map((x) => x.code)).toEqual(["MR02"]);
    process.env.VOLT_ERP_KEY = "";
    expect(await erp.erpCodes(ws)).toEqual([]);
    process.env.VOLT_ERP_KEY = KEY;
  });
});
afterAll(async () => {
  await db?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

describe("the key", () => {
  it("is needed, and a browser never gets in", async () => {
    delete process.env.VOLT_ERP_KEY;
    expect((await list.GET(req(auth), {} as never)).status).toBe(403);
    process.env.VOLT_ERP_KEY = "short";
    expect((await list.GET(req({ authorization: "Bearer short" }), {} as never)).status).toBe(403);
    process.env.VOLT_ERP_KEY = KEY;
    expect((await list.GET(req(), {} as never)).status).toBe(401);
    expect((await list.GET(req({ authorization: `Bearer ${"f".repeat(32)}` }), {} as never)).status).toBe(401);
    expect((await list.GET(req({ ...auth, origin: "https://volt.test" }), {} as never)).status).toBe(401);
    expect((await list.GET(req(auth), {} as never)).status).toBe(200);
  });
});

describe("versions", () => {
  it("shares released versions only, each line on its own, without restricted projects", async () => {
    const r = await erp.erpVersions();
    expect(r.restricted).toBe(1);
    expect(r.versions.map((v) => v.id)).toEqual([ids.old, ids.now, ids.variant]);
    expect(r.versions[1]).toMatchObject({ code: "GT-1", label: "2", status: "released", released_by: "Dev", variant: "" });
    expect(r.versions[2]).toMatchObject({ variant: "For ACME", customer: "ACME" });
    expect(r.versions[2].line).not.toBe(r.versions[1].line);
    await expect(erp.erpVersion(ids.draft)).rejects.toThrow(/no released version/);
    await expect(erp.erpVersion(ids.secret)).rejects.toThrow(/restricted/);
  });
  it("gives the BoM with one line for each part, and cables in metres", async () => {
    const v = await erp.erpVersion(ids.now);
    const by = Object.fromEntries(v.rows.map((r) => [r.key, r]));
    expect(by["pn:5SX40"]).toMatchObject({ qty: 2, part_number: "5SX40", supplier_part: "S-40", price: 90, approved: true, refs: "F1, F2" });
    expect(by["cb:OLFLEX1104G15"]).toMatchObject({ kind: "cable", qty: 2.35, unit: "m", refs: "W1, W2, W3", no_length: ["W3"] });
    expect(v.rows.filter((r) => r.key.startsWith("nm:"))).toHaveLength(1);
    expect(v.without_number).toBe(1);
  });
  it("notes the product that uses a version once", async () => {
    await erp.noteUse(ids.now, "GT 1500");
    await erp.noteUse(ids.now, "GT 1500");
    expect(await db.auditEvent.count({ where: { type: "erp.linked" } })).toBe(1);
  });
});

describe("stock from the ERP", () => {
  const part = (key: string, stock: number) => ({ key, code: "E-1", name: key, path: "/m/product.item/1", unit: "nos", stock, coming: 0, needed: 0, cost: 1, due: null });
  it("replaces the list when a run is complete, not before", async () => {
    await erp.takeErpParts({ run: "1", last: true, web: "https://erp.test", parts: [part("pn:AAAA", 1), part("pn:BBBB", 2)] });
    await erp.takeErpParts({ run: "2", last: false, web: "https://erp.test", parts: [part("pn:AAAA", 5)] });
    expect((await erp.erpParts()).map((p) => p.stock)).toEqual([5, 2]);
    await erp.takeErpParts({ run: "2", last: true, web: "https://erp.test", parts: [] });
    expect(await erp.erpParts()).toMatchObject([{ key: "pn:AAAA", href: "https://erp.test/m/product.item/1" }]);
  });
});
