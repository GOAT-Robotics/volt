import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { HttpError, type Ctx } from "./session";
import { parseRoles, rolesAllow, type Action, type Role } from "./roles";

/** True when the user only has guest access (no real workspace role). */
export function isGuestCtx(ctx: Ctx): boolean {
  return ctx.user.isGuest || ctx.roles.length === 0 || (ctx.roles.length === 1 && ctx.roles[0] === "GUEST");
}

/** External partner or guest: sees only the projects shared with them — no folders, user directory or groups. */
export function isOutsider(ctx: Ctx): boolean {
  return isGuestCtx(ctx) || ctx.user.external;
}

export function isAdmin(ctx: Ctx): boolean {
  return ctx.roles.includes("ADMIN");
}

export function assertAdmin(ctx: Ctx) {
  if (!isAdmin(ctx)) throw new HttpError(403, "Administrator access required");
}

/** May restrict a project and change its access list ("project.share"; never external partners). */
export function canShareProject(ctx: Ctx, _canManage?: boolean): boolean {
  if (ctx.user.external || isGuestCtx(ctx)) return false;
  return rolesAllow(ctx.roles, "project.share");
}

export const SHARE_DENIED = "Your role does not allow changing who can see projects";

/**
 * Prisma filter: the projects this user can see.
 *  - workspace admins: every project of the workspace
 *  - organization members whose role opens projects: every WORKSPACE project, and RESTRICTED
 *    projects whose access list names them
 *  - external partners and guests: only projects whose access list names them
 * Roles decide what they may do in a project they can see (lib/session › loadProject).
 */
export function projectScope(ctx: Ctx): Prisma.ProjectWhereInput {
  if (isAdmin(ctx)) return { workspaceId: ctx.workspace.id };
  if (!rolesAllow(ctx.roles, "project.view") && !rolesAllow(ctx.roles, "review.comment")) return { id: "__no_project_access__" };
  const listed: Prisma.ProjectWhereInput = { members: { some: { userId: ctx.user.id } } };
  if (isOutsider(ctx)) return { workspaceId: ctx.workspace.id, ...listed };
  return { workspaceId: ctx.workspace.id, OR: [{ visibility: "WORKSPACE" }, listed] };
}

/** Workspace roles are the only permission source. Project membership only grants project scope. */
export async function userRolesFor(userId: string, workspaceId: string, projectId?: string): Promise<Role[]> {
  const mem = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
  if (mem) return parseRoles(mem.roles);
  if (!projectId) return [];
  const invitedGuest = await db.projectMember.findFirst({ where: { projectId, userId, project: { workspaceId }, user: { isGuest: true } } });
  return invitedGuest ? ["GUEST"] : [];
}

export async function userCan(userId: string, workspaceId: string, projectId: string | undefined, a: Action) {
  return rolesAllow(await userRolesFor(userId, workspaceId, projectId), a);
}

/** Users that belong to an Entra group (as of their last sign-in). */
export async function usersInGroup(groupId: string): Promise<string[]> {
  const users = await db.user.findMany({ where: { disabled: false, groups: { contains: `"${groupId.replace(/"/g, "")}"` } }, select: { id: true } });
  return users.map((u) => u.id);
}

/** Request metadata for evidence / audit. */
export function reqMeta(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? req.headers.get("x-real-ip") ?? null;
  return { ip, userAgent: req.headers.get("user-agent") ?? "" };
}

export function baseUrl(req?: Request): string {
  const env = process.env.APP_URL ?? process.env.AUTH_URL;
  if (env) return env.replace(/\/$/, "");
  if (req) {
    const u = new URL(req.url);
    return `${u.protocol}//${u.host}`;
  }
  return "";
}

/**
 * Users who can see a project (for pickers and notifications): admins and its access list, plus —
 * for WORKSPACE projects — every organization member whose role opens projects.
 */
export async function projectAudience(projectId: string, workspaceId: string): Promise<{ userId: string; roles: Role[] }[]> {
  const p = await db.project.findUnique({ where: { id: projectId }, select: { visibility: true } });
  const listed = new Set((await db.projectMember.findMany({ where: { projectId }, select: { userId: true } })).map((m) => m.userId));
  const mems = await db.membership.findMany({ where: { workspaceId, user: { disabled: false } }, include: { user: { select: { external: true, isGuest: true } } } });
  const out = new Map<string, Role[]>();
  for (const m of mems) {
    const roles = parseRoles(m.roles);
    const outsider = m.user.external || m.user.isGuest || !roles.length || (roles.length === 1 && roles[0] === "GUEST");
    const sees = roles.includes("ADMIN") || listed.has(m.userId) || (p?.visibility !== "RESTRICTED" && !outsider && (rolesAllow(roles, "project.view") || rolesAllow(roles, "review.comment")));
    if (sees) out.set(m.userId, roles);
  }
  // invited guests without a workspace membership
  for (const id of listed) if (!out.has(id)) out.set(id, ["GUEST"]);
  return [...out].map(([userId, roles]) => ({ userId, roles }));
}

/** People on the project's list (its creator and anyone added) whose role permits project management — for notifications. */
export async function projectManagers(projectId: string, workspaceId: string): Promise<string[]> {
  const pms = await db.projectMember.findMany({ where: { projectId }, select: { userId: true } });
  const mems = await db.membership.findMany({ where: { workspaceId, userId: { in: pms.map((m) => m.userId) } }, include: { user: { select: { disabled: true } } } });
  const ids = new Set<string>();
  for (const m of mems) if (!m.user.disabled && rolesAllow(parseRoles(m.roles), "project.manage")) ids.add(m.userId);
  return [...ids];
}

export function contentDisposition(filename: string, inline = false) {
  const safe = filename.replace(/[\r\n"\\]/g, "_");
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export function fileResponse(data: Uint8Array | Buffer, opts: { filename: string; type: string; inline?: boolean; cache?: string }) {
  return new Response(new Uint8Array(data), {
    headers: {
      "content-type": opts.type,
      "content-length": String(data.byteLength),
      "content-disposition": contentDisposition(opts.filename, opts.inline),
      "x-content-type-options": "nosniff",
      "cache-control": opts.cache ?? "private, no-store",
    },
  });
}
