import { z } from "zod";
import { route, body } from "@/lib/api";
import { apiCtx, HttpError, loadProject } from "@/lib/session";
import { db, J } from "@/lib/db";
import { audit } from "@/lib/audit";
import { canShareProject } from "@/lib/access";
import { validateSteps } from "@/lib/approvals";

export const runtime = "nodejs";

export const GET = route<{ id: string }>(async (_req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const { project, can } = await loadProject(ctx, id);
  if (!can("project.view") && !can("review.comment")) throw new HttpError(403, "No access");
  return { project: { id: project.id, name: project.name, number: project.number, description: project.description, tags: J.parse<string[]>(project.tags, []), folderId: project.folderId, state: project.state, visibility: project.visibility, versionScheme: project.versionScheme, customScheme: project.customScheme } };
});

const Patch = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  number: z.string().trim().max(60).nullish(),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  folderId: z.string().nullish(),
  versionScheme: z.enum(["INTEGER", "DECIMAL", "LETTER", "CUSTOM"]).optional(),
  customScheme: z.string().trim().max(40).nullish(),
  state: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  visibility: z.enum(["WORKSPACE", "RESTRICTED"]).optional(),
  approvalSteps: z.array(z.object({ id: z.string().max(60).default(""), name: z.string().trim().min(1).max(80), userIds: z.array(z.string()).min(1).max(20) })).max(10).optional(),
});

export const PATCH = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const b = await body(req, Patch);
  const { project, can } = await loadProject(ctx, id);
  const settingsChange = Object.keys(b).some((k) => !["state", "visibility"].includes(k));
  if (settingsChange && !can("project.manage")) throw new HttpError(403, "Your role does not allow changing project settings");
  if (b.state !== undefined && b.state !== project.state && !can("project.archive")) throw new HttpError(403, "Your role does not allow archiving or restoring projects");
  if (b.visibility !== undefined && b.visibility !== project.visibility && !canShareProject(ctx)) throw new HttpError(403, "Your role does not allow restricting projects");
  if (b.approvalSteps) b.approvalSteps = await validateSteps(project.workspaceId, b.approvalSteps);
  if (b.folderId && !(await db.folder.findFirst({ where: { id: b.folderId, workspaceId: project.workspaceId } }))) throw new HttpError(400, "Folder not found");
  if (b.number && b.number !== project.number && (await db.project.findFirst({ where: { workspaceId: project.workspaceId, number: b.number, id: { not: id } } }))) throw new HttpError(409, `Project number ${b.number} is already used`);
  if (b.versionScheme && (b.versionScheme !== project.versionScheme || (b.customScheme ?? null) !== project.customScheme)) {
    const released = await db.version.count({ where: { projectId: id, releasedAt: { not: null } } });
    if (released) throw new HttpError(409, "The version scheme cannot change after the first release");
    if (b.versionScheme === "CUSTOM" && !b.customScheme?.includes("{n}")) throw new HttpError(400, "Custom scheme must contain {n}");
  }
  const data = {
    ...(b.name !== undefined && { name: b.name }),
    ...(b.number !== undefined && { number: b.number || null }),
    ...(b.description !== undefined && { description: b.description }),
    ...(b.tags !== undefined && { tags: JSON.stringify([...new Set(b.tags)]) }),
    ...(b.folderId !== undefined && { folderId: b.folderId || null }),
    ...(b.versionScheme !== undefined && { versionScheme: b.versionScheme, customScheme: b.versionScheme === "CUSTOM" ? b.customScheme ?? null : null }),
    ...(b.state !== undefined && { state: b.state }),
    ...(b.visibility !== undefined && { visibility: b.visibility }),
    ...(b.approvalSteps !== undefined && { approvalSteps: JSON.stringify(b.approvalSteps) }),
  };
  await db.project.update({ where: { id }, data });
  if (b.visibility === "RESTRICTED" && project.visibility !== "RESTRICTED") {
    // keep everyone who is working on it now: the person restricting it and open reviewers
    const keep = new Set<string>([ctx.user.id]);
    const open = await db.reviewAssignment.findMany({ where: { decision: "PENDING", userId: { not: null }, review: { status: "OPEN", version: { projectId: id } } }, select: { userId: true } });
    open.forEach((a) => a.userId && keep.add(a.userId));
    for (const userId of keep) await db.projectMember.upsert({ where: { projectId_userId: { projectId: id, userId } }, update: {}, create: { projectId: id, userId, roles: "" } });
  }
  const type = b.state && b.state !== project.state ? "project.archive" : b.visibility && b.visibility !== project.visibility ? "project.visibility" : "project.update";
  await audit({ workspaceId: project.workspaceId, projectId: id, actorId: ctx.user.id, type, data: { ...b, ...(b.state ? { state: b.state } : {}) } });
  return { ok: true };
});

/**
 * Permanent deletion — the "project.delete" permission (Admin role by default); the project name as
 * confirmation. Projects with released or signed versions are records: only archived, unless the
 * workspace allows deleting them (Administration → General → Access). Never while a review is open.
 */
export const DELETE = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  const { id } = await params;
  const { project, can } = await loadProject(ctx, id);
  if (!can("project.delete") || project.workspaceId !== ctx.workspace.id) throw new HttpError(403, "Your role does not allow deleting projects");
  const b = await body(req, z.object({ confirm: z.string() }));
  if (b.confirm.trim() !== project.name) throw new HttpError(400, "Type the project name to confirm deletion");
  const records = await deletionBlockers(id);
  if (records.openReviews) throw new HttpError(409, "A review of this project is open — close it (recall the version) before deleting the project");
  if (records.released && !ctx.settings.access.deleteReleased) throw new HttpError(409, "This project has released or signed versions; they are records and the workspace keeps them. Archive the project instead.");
  const versions = await db.version.count({ where: { projectId: id } });
  await db.project.delete({ where: { id } });
  // project-scoped audit rows keep projectId as plain text; the deletion itself is recorded at workspace level
  await audit({ workspaceId: project.workspaceId, projectId: null, actorId: ctx.user.id, type: "project.delete", data: { projectId: id, name: project.name, number: project.number, versions } });
  return { ok: true };
});

/** what stands in the way of deleting a project */
async function deletionBlockers(projectId: string) {
  const [released, openReviews] = await Promise.all([
    db.version.count({ where: { projectId, OR: [{ releasedAt: { not: null } }, { signedAt: { not: null } }, { status: { in: ["RELEASED", "SIGNED", "APPROVED"] } }] } }),
    db.review.count({ where: { status: "OPEN", version: { projectId } } }),
  ]);
  return { released, openReviews };
}
