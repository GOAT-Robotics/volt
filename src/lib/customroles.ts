import "server-only";
import { db } from "./db";
import { ASSIGNABLE_ROLES, isCustomRole, ROLE_LABEL, setCustomRoleActions, type BuiltinRole, type Role } from "./roles";
import { HttpError } from "./session";

/**
 * Custom roles live in the database; rolesAllow() reads them from an in-process registry that is
 * refreshed here (at most every few seconds, and immediately after an admin changes a role).
 */
let loadedAt = 0;
let names = new Map<string, string>();
const TTL = 5_000;

export async function loadCustomRoles(force = false) {
  if (!force && Date.now() - loadedAt < TTL) return;
  const rows = await db.customRole.findMany({ select: { id: true, name: true, actions: true, audience: true } });
  setCustomRoleActions(rows);
  names = new Map(rows.map((r) => [r.id, r.name]));
  loadedAt = Date.now();
}

/** display name of a role ("Designer", "External designer") */
export function roleName(r: Role): string {
  return isCustomRole(r) ? names.get(r.slice(7)) ?? "Custom role (deleted)" : ROLE_LABEL[r as BuiltinRole] ?? r;
}
export const roleNames = (roles: Role[]) => roles.map(roleName);

/**
 * Roles an admin may give an organization member: built-in roles and this workspace's custom roles
 * for organization members (INTERNAL). Throws on anything else.
 */
export async function memberRoles(workspaceId: string, input: string[]): Promise<Role[]> {
  const out: Role[] = [];
  for (const raw of [...new Set(input.map((r) => r.trim()))]) {
    if (isCustomRole(raw)) {
      const r = await db.customRole.findFirst({ where: { id: raw.slice(7), workspaceId } });
      if (!r) throw new HttpError(400, "Unknown custom role");
      if (r.audience !== "INTERNAL") throw new HttpError(400, `“${r.name}” is a role for external partners`);
      out.push(raw);
    } else if ((ASSIGNABLE_ROLES as readonly string[]).includes(raw.toUpperCase())) out.push(raw.toUpperCase() as Role);
    else throw new HttpError(400, `Unknown role ${raw}`);
  }
  return out;
}
