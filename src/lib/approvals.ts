/**
 * Mandatory approval steps — approvals that cannot be bypassed.
 *
 * The workspace (Administration → Approval rules) and each project (project Access & approvals) list
 * steps such as "Electrical lead" or "Safety sign-off", each with the people who may give it. On
 * submit the server adds every step to the review, whatever the submitter chose; the review cannot
 * complete until each step has one approval. A project may add steps, never remove the workspace's.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { HttpError } from "./session";
import { parseRoles, rolesAllow } from "./roles";
import { parseProjectSteps, type ApprovalStep, type WorkspaceSettings } from "./settings";

export type ResolvedStep = ApprovalStep & { source: "workspace" | "project" };

/** the steps that apply to a project: the workspace's, then the project's own */
export function stepsFor(settings: WorkspaceSettings, project: { approvalSteps?: string | null }): ResolvedStep[] {
  return [...settings.approvalRules.steps.map((s) => ({ ...s, source: "workspace" as const })), ...parseProjectSteps(project.approvalSteps).map((s) => ({ ...s, source: "project" as const }))];
}

/** people allowed in a step: active members of the workspace whose role may approve */
export async function approversOf(workspaceId: string, userIds: string[]): Promise<Map<string, { id: string; name: string; email: string }>> {
  if (!userIds.length) return new Map();
  const mems = await db.membership.findMany({ where: { workspaceId, userId: { in: userIds }, user: { disabled: false, external: false } }, include: { user: true } });
  return new Map(mems.filter((m) => rolesAllow(parseRoles(m.roles), "review.approve")).map((m) => [m.userId, { id: m.user.id, name: m.user.name, email: m.user.email }]));
}

/** validates steps an admin or project manager saves: names, people who may approve, no duplicates */
export async function validateSteps(workspaceId: string, steps: { id?: string; name: string; userIds: string[] }[]): Promise<ApprovalStep[]> {
  const all = [...new Set(steps.flatMap((s) => s.userIds))];
  const ok = await approversOf(workspaceId, all);
  const names = new Set<string>();
  return steps.map((s) => {
    const name = s.name.trim();
    if (!name) throw new HttpError(400, "Every approval step needs a name");
    if (names.has(name.toLowerCase())) throw new HttpError(400, `Two approval steps are called “${name}”`);
    names.add(name.toLowerCase());
    const userIds = [...new Set(s.userIds)];
    if (!userIds.length) throw new HttpError(400, `Add at least one approver to “${name}”`);
    const bad = userIds.filter((u) => !ok.has(u));
    if (bad.length) throw new HttpError(400, `“${name}”: everyone in a step must be an active workspace member whose role may approve`);
    return { id: s.id && /^[\w-]{1,60}$/.test(s.id) ? s.id : randomUUID(), name, userIds };
  });
}

/**
 * The assignments a review gets for the mandatory steps. Every eligible person of a step is asked;
 * one approval covers the step (the others become COVERED). Authors and the submitter are left out
 * when self-approval is off. Throws when a step has nobody left who may approve.
 */
export async function stepAssignments(
  workspaceId: string,
  steps: ResolvedStep[],
  opts: { exclude: Set<string>; startOrder: number },
): Promise<{ order: number; userId: string; stepId: string; stepName: string; canApprove: true }[]> {
  const ok = await approversOf(workspaceId, [...new Set(steps.flatMap((s) => s.userIds))]);
  const out: { order: number; userId: string; stepId: string; stepName: string; canApprove: true }[] = [];
  let order = opts.startOrder;
  for (const s of steps) {
    const people = s.userIds.filter((u) => ok.has(u) && !opts.exclude.has(u));
    if (!people.length) {
      const why = s.userIds.some((u) => ok.has(u)) ? "the only approvers of this step are the author or the submitter" : "none of its approvers may approve any more";
      throw new HttpError(409, `Required approval step “${s.name}” has nobody who can approve this version (${why}). Ask a workspace admin to update the approval rules.`);
    }
    for (const userId of people) out.push({ order, userId, stepId: s.id, stepName: s.name, canApprove: true });
    order++;
  }
  return out;
}
