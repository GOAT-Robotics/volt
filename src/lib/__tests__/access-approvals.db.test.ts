/**
 * System-wide access and mandatory approval steps, against a real (temporary) SQLite database:
 * who sees which project, and that required approvers are added on submit, cannot be skipped and are
 * covered by one approval per step.
 */
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "volt-access-"));
process.env.DATABASE_URL = `file:${path.join(dir, "t.db")}`;

vi.mock("@/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: () => undefined }));
vi.mock("@/lib/release", () => ({ releaseOnApproval: async () => true }));
vi.mock("@/lib/signing/service", () => ({ approvalSignature: async () => null, invalidateApprovals: async () => undefined }));

type Mods = {
  db: typeof import("@/lib/db").db;
  session: typeof import("@/lib/session");
  access: typeof import("@/lib/access");
  workflow: typeof import("@/lib/workflow");
};
let m: Mods;
const ids: Record<string, string> = {};

beforeAll(async () => {
  execSync("npx prisma db push --skip-generate --accept-data-loss", { env: { ...process.env }, stdio: "ignore" });
  m = { db: (await import("@/lib/db")).db, session: await import("@/lib/session"), access: await import("@/lib/access"), workflow: await import("@/lib/workflow") };
  const { db } = m;
  const ws = await db.workspace.create({ data: { slug: "default", name: "W", settings: "{}" } });
  ids.ws = ws.id;
  const mk = async (key: string, roles: string, extra: Record<string, unknown> = {}) => {
    const u = await db.user.create({ data: { email: `${key}@x.test`, name: key, ...extra } });
    if (roles !== "-") await db.membership.create({ data: { workspaceId: ws.id, userId: u.id, roles } });
    ids[key] = u.id;
  };
  await mk("admin", "ADMIN");
  await mk("designer", "DESIGNER");
  await mk("viewer", "VIEWER");
  await mk("norole", "");
  await mk("lead1", "APPROVER");
  await mk("lead2", "APPROVER");
  await mk("safety", "APPROVER");
  await mk("partner", "-", { external: true });
  const open = await db.project.create({ data: { workspaceId: ws.id, name: "Open", createdById: ids.designer, members: { create: { userId: ids.designer, roles: "" } } } });
  const secret = await db.project.create({ data: { workspaceId: ws.id, name: "Secret", visibility: "RESTRICTED", createdById: ids.admin, members: { create: [{ userId: ids.lead1, roles: "" }] } } });
  ids.open = open.id;
  ids.secret = secret.id;
  // workspace rule: an "Electrical lead" step (lead1 or lead2) and a "Safety" step
  await db.workspace.update({
    where: { id: ws.id },
    data: { settings: JSON.stringify({ approvalRules: { steps: [{ id: "lead", name: "Electrical lead", userIds: [ids.lead1, ids.lead2] }, { id: "safety", name: "Safety", userIds: [ids.safety] }], defaultReviewers: [] } }) },
  });
}, 120_000);

afterAll(async () => {
  await m?.db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

const ctx = async (key: string) => (await m.session.ctxForUser(ids[key], { authTime: Date.now() / 1000 }))!;
const sees = async (key: string, projectId: string) => !!(await m.session.loadProject(await ctx(key), projectId).catch(() => null));

describe("system-wide project visibility", () => {
  it("members whose role opens projects see every workspace project without being added", async () => {
    expect(await sees("viewer", ids.open)).toBe(true);
    expect(await sees("lead2", ids.open)).toBe(true);
    const list = await m.db.project.findMany({ where: m.access.projectScope(await ctx("viewer")) });
    expect(list.map((p) => p.name)).toEqual(["Open"]);
  });
  it("restricted projects: only the access list and admins", async () => {
    expect(await sees("viewer", ids.secret)).toBe(false);
    expect(await sees("lead1", ids.secret)).toBe(true);
    expect(await sees("admin", ids.secret)).toBe(true);
  });
  it("people without a role see nothing", async () => {
    expect(await sees("norole", ids.open)).toBe(false);
  });
});

describe("mandatory approval steps", () => {
  let reviewId = "";
  it("are added on submit even when the submitter picked nobody, one assignment per eligible person", async () => {
    const v = await m.db.version.create({ data: { projectId: ids.open, seq: 1, label: "1", status: "DRAFT", summary: "", doc: "{}", docHash: "x", createdById: ids.designer } });
    ids.v = v.id;
    const c = await ctx("designer");
    const p = await m.db.project.findUniqueOrThrow({ where: { id: ids.open } });
    const r = await m.workflow.startReview(c, { ...v, project: p }, { reviewers: [], dueDate: null, instructions: "", sequential: false });
    reviewId = r.id;
    const a = await m.db.reviewAssignment.findMany({ where: { reviewId }, orderBy: { order: "asc" } });
    expect(a.map((x) => [x.stepName, x.userId])).toEqual([
      ["Electrical lead", ids.lead1],
      ["Electrical lead", ids.lead2],
      ["Safety", ids.safety],
    ]);
  });
  it("one approval covers a step; the review waits for every step", async () => {
    await m.workflow.decide(await ctx("lead2"), reviewId, ["APPROVER"], "APPROVED", "", { fullName: "lead2", ip: null, userAgent: "" });
    const a = await m.db.reviewAssignment.findMany({ where: { reviewId } });
    expect(a.find((x) => x.userId === ids.lead1)?.decision).toBe("COVERED");
    expect((await m.db.version.findUniqueOrThrow({ where: { id: ids.v } })).status).toBe("IN_REVIEW");
    const info = await m.workflow.reviewInfo(await ctx("designer"), ids.v, ["DESIGNER"]);
    expect(info.waiting.join(" ")).toContain("Safety (required)");
    // the covered approver has nothing left to decide
    await expect(m.workflow.decide(await ctx("lead1"), reviewId, ["APPROVER"], "APPROVED", "", { fullName: "lead1", ip: null, userAgent: "" })).rejects.toThrow();
    await m.workflow.decide(await ctx("safety"), reviewId, ["APPROVER"], "APPROVED", "", { fullName: "safety", ip: null, userAgent: "" });
    expect((await m.db.version.findUniqueOrThrow({ where: { id: ids.v } })).status).toBe("APPROVED");
  });
  it("an author in a step is left out; a step with nobody else refuses the submission", async () => {
    const v = await m.db.version.create({ data: { projectId: ids.open, seq: 2, label: "2", status: "DRAFT", summary: "", doc: "{}", docHash: "x", createdById: ids.safety } });
    const p = await m.db.project.findUniqueOrThrow({ where: { id: ids.open } });
    await expect(m.workflow.startReview(await ctx("safety"), { ...v, project: p }, { reviewers: [], dueDate: null, instructions: "", sequential: false })).rejects.toThrow(/Safety/);
  });
  it("reviewers on a restricted project must be on its list; step approvers are added to it", async () => {
    const v = await m.db.version.create({ data: { projectId: ids.secret, seq: 1, label: "1", status: "DRAFT", summary: "", doc: "{}", docHash: "x", createdById: ids.admin } });
    const p = await m.db.project.findUniqueOrThrow({ where: { id: ids.secret } });
    await expect(m.workflow.startReview(await ctx("admin"), { ...v, project: p }, { reviewers: [{ userId: ids.viewer }], dueDate: null, instructions: "", sequential: false })).rejects.toThrow(/cannot see this project/);
    await m.workflow.startReview(await ctx("admin"), { ...v, project: p }, { reviewers: [], dueDate: null, instructions: "", sequential: false });
    expect(await sees("safety", ids.secret)).toBe(true);
  });
});
