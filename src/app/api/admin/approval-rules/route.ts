import { z } from "zod";
import { route, body } from "@/lib/api";
import { apiCtx, HttpError } from "@/lib/session";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/access";
import { parseSettings } from "@/lib/settings";
import { approversOf, validateSteps } from "@/lib/approvals";

export const runtime = "nodejs";

const Body = z.object({
  steps: z.array(z.object({ id: z.string().max(60).default(""), name: z.string().trim().min(1).max(80), userIds: z.array(z.string()).min(1).max(20) })).max(10),
  defaultReviewers: z.array(z.string()).max(20),
});

/**
 * Workspace approval rules: mandatory approval steps on every review, and the reviewers the submit
 * dialog suggests. Admins only; every change is audited.
 */
export const PUT = route(async (req) => {
  const ctx = await apiCtx();
  assertAdmin(ctx);
  const b = await body(req, Body);
  const steps = await validateSteps(ctx.workspace.id, b.steps);
  const ids = [...new Set(b.defaultReviewers)];
  if (ids.length) {
    const mems = await db.membership.count({ where: { workspaceId: ctx.workspace.id, userId: { in: ids }, user: { disabled: false } } });
    if (mems !== ids.length) throw new HttpError(400, "Default reviewers must be active workspace members");
  }
  const ws = await db.workspace.findUniqueOrThrow({ where: { id: ctx.workspace.id } });
  const before = parseSettings(ws.settings);
  const raw = JSON.parse(ws.settings || "{}") as Record<string, unknown>;
  await db.workspace.update({ where: { id: ws.id }, data: { settings: JSON.stringify({ ...raw, approvalRules: { steps, defaultReviewers: ids } }) } });
  const names = await approversOf(ctx.workspace.id, [...new Set(steps.flatMap((s) => s.userIds))]);
  await audit({
    workspaceId: ws.id,
    actorId: ctx.user.id,
    type: "admin.settings",
    data: { changed: ["approvalRules"], before: before.approvalRules.steps.map((s) => s.name), steps: steps.map((s) => `${s.name}: ${s.userIds.map((u) => names.get(u)?.name ?? u).join(" / ")}`), defaultReviewers: ids.length },
  });
  return { ok: true };
});
