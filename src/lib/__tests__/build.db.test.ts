/**
 * Accepted findings, release checklist, parts list and merging between version lines against a real
 * (temporary) SQLite database: permissions, what is recorded, and what stops a submit.
 */
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Doc } from "@/core/model";
import { newDoc } from "@/core/doc";
import { newElement } from "@/core/ops";
import { runChecks } from "@/core/findings";
import { applyMerge, defaultPick, planMerge } from "@/core/merge";
import { DEFAULT_RELEASE_CHECKS } from "@/core/release-checks";
import { twoPin } from "@/core/__tests__/helpers";

const dir = mkdtempSync(path.join(tmpdir(), "volt-build-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;

vi.mock("@/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: () => undefined }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: () => undefined }));

type M = { db: typeof import("@/lib/db").db; session: typeof import("@/lib/session"); findings: typeof import("@/lib/findings"); parts: typeof import("@/lib/parts"); merges: typeof import("@/lib/merges"); versioning: typeof import("@/lib/versioning"); submit: typeof import("@/lib/submit"); review: typeof import("@/lib/ai/review") };
let m: M;
const ids: Record<string, string> = {};
const ctx = async (key: string) => (await m.session.ctxForUser(ids[key], { authTime: Date.now() / 1000 }))!;

/** F1 40 A feeding a relay through 2.5 mm² (one rule-check error), the relay without a part number */
function drawing(): Doc {
  const d = newDoc("Robot");
  const p = d.pages[0];
  const f = newElement(d, p, twoPin("fuse", { name: "Fuse", prefix: "F" }), { x: 105, y: 105 }), k = newElement(d, p, twoPin("relay", { name: "Relay" }), { x: 305, y: 105 });
  ((f.info = { label: "F1", rating: "40 A", manufacturer_reference: "5SX 40" }), (k.info = { label: "K1" }));
  p.wires.push({ id: "w1", a: { k: "pin", el: f.id, pin: "2" }, b: { k: "pin", el: k.id, pin: "1" }, pts: [{ x: 105, y: 125 }, { x: 305, y: 85 }], label: "1", section: "2.5 mm²" });
  return d;
}
const mkVersion = async (projectId: string, seq: number, label: string, doc: Doc, extra: object = {}) =>
  (await m.db.version.create({ data: { projectId, seq, label, status: "DRAFT", summary: label, doc: JSON.stringify(doc), docHash: m.versioning.docHash(doc), createdById: ids.designer, ...extra } })).id;
const settings = async (s: object) => void (await m.db.workspace.update({ where: { id: ids.ws }, data: { settings: JSON.stringify(s) } }));

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "ignore" });
  m = { db: (await import("@/lib/db")).db, session: await import("@/lib/session"), findings: await import("@/lib/findings"), parts: await import("@/lib/parts"), merges: await import("@/lib/merges"), versioning: await import("@/lib/versioning"), submit: await import("@/lib/submit"), review: await import("@/lib/ai/review") };
  const { db } = m;
  ids.ws = (await db.workspace.create({ data: { slug: "default", name: "W", settings: "{}" } })).id;
  for (const [key, roles, extra] of [["admin", "ADMIN", {}], ["designer", "DESIGNER", {}], ["approver", "APPROVER", {}], ["approver2", "APPROVER", {}], ["viewer", "VIEWER", {}], ["partner", "-", { external: true }]] as const) {
    const u = await db.user.create({ data: { email: `${key}@x.test`, name: key, ...extra } });
    if (roles !== "-") await db.membership.create({ data: { workspaceId: ids.ws, userId: u.id, roles } });
    ids[key] = u.id;
  }
  ids.project = (await db.project.create({ data: { workspaceId: ids.ws, name: "Robot", createdById: ids.designer } })).id;
  ids.v1 = await mkVersion(ids.project, 1, "1", drawing());
}, 120_000);

afterAll(async () => {
  await m?.db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

describe("accepting findings", () => {
  const over = async () => runChecks(m.versioning.parseDoc((await m.db.version.findUniqueOrThrow({ where: { id: ids.v1 } })).doc)).find((f) => f.code === "erc.overcurrent")!;

  it("needs a reason, permission, and a finding that is really there", async () => {
    const { key } = await over();
    await expect(m.findings.acceptFindings(await ctx("designer"), ids.v1, { keys: [key], reason: " " })).rejects.toThrow(/Say why/);
    await expect(m.findings.acceptFindings(await ctx("viewer"), ids.v1, { keys: [key], reason: "short run" })).rejects.toThrow(/permission/);
    await expect(m.findings.acceptFindings(await ctx("designer"), ids.v1, { keys: ["erc.short|nothing|"], reason: "short run" })).rejects.toThrow(/no longer in the saved drawing/);
  });

  it("the AI reviewer posts it once, closes it when accepted and does not post it again", async () => {
    await settings({ aiReview: { enabled: true, onSubmit: true, useModel: false, minLevel: "warning", instructions: "" } });
    await m.review.runAiReview(ids.v1, { trigger: "manual", actorId: ids.designer });
    const open = () => m.db.comment.findMany({ where: { versionId: ids.v1, parentId: null, status: "OPEN", body: { contains: "F1 (40 A)" } } });
    const [c] = await open();
    expect(c.finding).toBeTruthy();
    const r = await m.findings.acceptFindings(await ctx("designer"), ids.v1, { commentIds: [c.id], reason: "20 cm inside the box, short-circuit proof" });
    expect(r).toEqual({ accepted: 1, closed: 1 });
    expect((await m.db.comment.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("REJECTED");
    expect((await m.db.comment.findFirstOrThrow({ where: { parentId: c.id } })).body).toMatch(/Accepted as intended: 20 cm/);
    await m.review.runAiReview(ids.v1, { trigger: "manual", actorId: ids.designer });
    expect(await open()).toEqual([]);
    const ev = await m.db.auditEvent.findFirstOrThrow({ where: { type: "ai.review" }, orderBy: { createdAt: "desc" } });
    expect(ev.data).toMatch(/Accepted by the team as intended, not posted again \(1\)/);
    const [a] = await m.findings.acceptedFindings(ids.project);
    expect(a).toMatchObject({ by: "designer", version: "1", reason: "20 cm inside the box, short-circuit proof" });
  });

  it("can be withdrawn", async () => {
    const [a] = await m.findings.acceptedFindings(ids.project);
    await expect(m.findings.withdrawFinding(await ctx("viewer"), a.id)).rejects.toThrow();
    await m.findings.withdrawFinding(await ctx("approver"), a.id);
    expect(await m.findings.acceptedFindings(ids.project)).toEqual([]);
    expect(await m.db.auditEvent.count({ where: { type: { in: ["finding.accept", "finding.withdraw"] } } })).toBe(2);
  });

  it("findings about the library can be accepted too", async () => {
    const d = drawing();
    Object.values(d.defs)[0].source = { libraryElementId: "gone", revision: 1 };
    const v = await mkVersion(ids.project, 90, "lib", d);
    const f = runChecks(d, { validate: { library: { gone: null } } }).find((x) => x.code === "lib.broken")!;
    expect(await m.findings.acceptFindings(await ctx("designer"), v, { keys: [f.key], reason: "drawn on another server" })).toMatchObject({ accepted: 1 });
    await m.db.acceptedFinding.deleteMany({ where: { versionId: v } });
    await m.db.version.delete({ where: { id: v } });
  });
});

describe("parts list", () => {
  it("designers add drafts, approvers of the library approve, partners see nothing", async () => {
    const d = await ctx("designer"), admin = await ctx("admin");
    const P = (b: object) => m.parts.PartBody.parse(b);
    await expect(m.parts.createPart(d, P({ partNumber: "5SX 40", status: "APPROVED" }))).rejects.toThrow(/Only library approvers/);
    const p = await m.parts.createPart(d, P({ partNumber: "5SX40", manufacturer: "Siemens", aliases: ["5SX-40", "LS 40 A"] }));
    expect(p).toMatchObject({ status: "DRAFT", aliases: ["LS 40 A"] }); // "5SX-40" is the same number
    // another spelling of a known part is not a second part
    await expect(m.parts.createPart(d, P({ partNumber: "ls 40a" }))).rejects.toThrow(/already belongs to Siemens 5SX40/);
    // prices and suppliers stay inside the organization, also in reports and files
    expect((await m.parts.partsFor(admin, ids.ws))?.size).toBeGreaterThan(0);
    expect(await m.parts.partsFor({ ...admin, user: { ...admin.user, external: true } }, ids.ws)).toBeUndefined();
    // a change of one field over the API leaves the others alone
    expect(m.parts.PartPatch.parse({ price: 12, bogus: 1 })).toEqual({ price: 12 });
    expect(m.parts.PartPatch.safeParse({ price: "x" }).success).toBe(false);
    await expect(m.parts.updatePart(d, p.id, { status: "APPROVED" })).rejects.toThrow(/approvers/);
    expect((await m.parts.updatePart(admin, p.id, { status: "APPROVED" })).status).toBe("APPROVED");
    await expect(m.parts.updatePart(d, p.id, { manufacturer: "Other" })).rejects.toThrow(/This part is approved/);
    expect((await m.parts.updatePart(d, p.id, { aliases: ["LS 40 A", "5SX4 LS"] })).aliases).toHaveLength(2);
    expect(m.parts.mayReadParts(await ctx("viewer"))).toBe(true);
    const partner = await ctx("partner");
    expect(partner && m.parts.mayReadParts(partner)).toBeFalsy();
  });
  it("says what drawings use that the list lacks, and where a part is used", async () => {
    const d = await ctx("designer");
    expect(await m.parts.partsToAdd(d)).toMatchObject({ groups: [], projects: 1, listed: 1 });
    const [p] = await m.parts.listParts(ids.ws);
    expect(await m.parts.partUsage(d, p.id)).toMatchObject([{ project: "Robot", qty: 1, spellings: ["5SX 40"] }]);
  });
});

describe("release checklist on submit", () => {
  it("a point set to block stops the submit and says what is missing; a warning does not", async () => {
    const d = await ctx("designer");
    const reviewers = [{ userId: ids.approver }, { userId: ids.approver2 }];
    await settings({ releaseChecks: { ...DEFAULT_RELEASE_CHECKS, partNumbers: "block" } });
    await expect(m.submit.submitForReview(await ctx("designer"), ids.v1, { reviewers })).rejects.toThrow(/release checklist is not complete: 1 of 2 BOM lines without a part number/);
    expect((await m.db.version.findUniqueOrThrow({ where: { id: ids.v1 } })).status).toBe("DRAFT");
    await settings({ releaseChecks: { ...DEFAULT_RELEASE_CHECKS } });
    void d;
    const r = await m.submit.submitForReview(await ctx("designer"), ids.v1, { reviewers });
    expect(r.checklist.items.find((i) => i.id === "partNumbers")).toMatchObject({ ok: false, mode: "warn" });
    expect((await m.db.version.findUniqueOrThrow({ where: { id: ids.v1 } })).status).toBe("IN_REVIEW");
  });
});

describe("merging into a variant", () => {
  it("finds the common version, applies, remembers what was left out and measures the next merge from there", async () => {
    const { db } = m;
    await db.version.update({ where: { id: ids.v1 }, data: { status: "RELEASED" } });
    const v1 = m.versioning.parseDoc((await db.version.findUniqueOrThrow({ where: { id: ids.v1 } })).doc);
    const variant = await db.variant.create({ data: { projectId: ids.project, code: "ACME", name: "ACME", baseVersionId: ids.v1, baseLabel: "1", createdById: ids.designer } });
    ids.acme = await mkVersion(ids.project, 2, "1-ACME.1", v1, { variantId: variant.id, parentId: ids.v1 });
    const el = (d: Doc, r: string) => d.pages[0].elements.find((e) => e.info.label === r)!;
    const v2 = structuredClone(v1);
    ((el(v2, "K1").info.rating = "24 V"), (el(v2, "F1").info.rating = "16 A"));
    ids.v2 = await mkVersion(ids.project, 3, "2", v2, { parentId: ids.v1 });

    const d = await ctx("designer");
    const a = () => m.versioning.loadVersion(d, ids.acme).then((x) => x);
    const s = await m.merges.mergeSources(await a());
    expect(s.sources).toMatchObject([{ label: "2", line: "Main line", suggested: true }]);
    await expect(m.merges.mergeInput(d, await a(), ids.v1)).rejects.toThrow(/already has its changes/);

    const input = await m.merges.mergeInput(d, await a(), ids.v2);
    expect([input.base.label, input.bases.length]).toEqual(["1", 1]);
    const ours = structuredClone(v1);
    const plan = planMerge(input.bases, input.theirs, ours);
    const k1 = plan.changes.find((c) => c.label === "K1")!, f1 = plan.changes.find((c) => c.label === "F1")!;
    expect(defaultPick(plan)).toHaveLength(2);
    applyMerge(ours, input.theirs, plan, [k1.key]);
    await db.version.update({ where: { id: ids.acme }, data: { doc: JSON.stringify(ours) } });
    await m.merges.recordMerge(d, await a(), { fromVersionId: ids.v2, fromHash: input.from.hash, applied: 1, skipped: [f1.mark] });

    // the same source again: K1 is there, F1 was left out
    const again = await m.merges.mergeInput(d, await a(), ids.v2);
    expect(again.bases).toHaveLength(2);
    expect(planMerge([again.bases[0]], again.theirs, ours, { skipped: again.skipped }).changes.map((c) => [c.label, c.state])).toEqual([["F1", "skipped"]]);
    // v2 was still a draft and moves on: it no longer counts as common ground, its later change shows
    ((el(v2, "K1").info.rating = "24 V, 6 A"), await db.version.update({ where: { id: ids.v2 }, data: { doc: JSON.stringify(v2) } }));
    const later = await m.merges.mergeInput(d, await a(), ids.v2);
    expect(later.bases).toHaveLength(1);
    expect(planMerge(later.bases, later.theirs, ours, { skipped: later.skipped }).changes.find((c) => c.label === "K1")).toBeTruthy();
    expect((await m.merges.mergeSources(await a())).history[0]).toMatchObject({ from: "2", applied: 1, skipped: 1, by: "designer" });
  });
});
