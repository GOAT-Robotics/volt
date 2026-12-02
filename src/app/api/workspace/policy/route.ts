import { route } from "@/lib/api";
import { apiCtx, loadProject } from "@/lib/session";
import { db } from "@/lib/db";
import { effectivePolicy } from "@/lib/projects";
import { approversOf, stepsFor } from "@/lib/approvals";
import { projectAudience } from "@/lib/access";
import { rolesAllow } from "@/lib/roles";

export const runtime = "nodejs";

/**
 * Approval policy (optionally with a project's template override: ?projectId=). With a project: its
 * mandatory approval steps (added on submit, cannot be removed) and the workspace's default reviewers
 * who can see the project and may review.
 */
export const GET = route(async (req) => {
  const ctx = await apiCtx();
  const pid = new URL(req.url).searchParams.get("projectId");
  if (!pid) return { approval: ctx.settings.approval };
  const { project } = await loadProject(ctx, pid);
  const steps = stepsFor(ctx.settings, project);
  const ids = [...new Set([...steps.flatMap((s) => s.userIds), ...ctx.settings.approvalRules.defaultReviewers])];
  const [ok, users, audience] = await Promise.all([
    approversOf(project.workspaceId, ids),
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }),
    projectAudience(pid, project.workspaceId),
  ]);
  const byId = new Map(users.map((u) => [u.id, u]));
  const roles = new Map(audience.map((a) => [a.userId, a.roles]));
  return {
    approval: await effectivePolicy(project, ctx.settings),
    steps: steps.map((s) => ({ id: s.id, name: s.name, source: s.source, people: s.userIds.filter((u) => ok.has(u)).map((u) => ({ id: u, name: byId.get(u)?.name ?? "Unknown" })) })),
    defaultReviewers: ctx.settings.approvalRules.defaultReviewers
      .filter((u) => u !== ctx.user.id && roles.has(u) && rolesAllow(roles.get(u)!, "review.decide") && byId.has(u))
      .map((u) => ({ id: u, name: byId.get(u)!.name, email: byId.get(u)!.email, roles: roles.get(u)! as string[] })),
  };
});
