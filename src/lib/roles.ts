export const ROLES = ["ADMIN", "OWNER", "DESIGNER", "REVIEWER", "APPROVER", "SIGNATORY", "VIEWER", "GUEST"] as const;
export type BuiltinRole = (typeof ROLES)[number];
/**
 * Reviewing, approving and signing are one role: the Approver. REVIEWER and SIGNATORY are earlier
 * roles that are read as APPROVER (parseRoles) and are no longer offered.
 */
export const LEGACY_ROLES: readonly BuiltinRole[] = ["REVIEWER", "SIGNATORY"];
/** the roles an admin assigns */
export const ASSIGNABLE_ROLES = ROLES.filter((r) => !LEGACY_ROLES.includes(r));
/** a built-in role, or an admin-defined custom role ("custom:<id>", see lib/customroles) */
export type Role = BuiltinRole | `custom:${string}`;
export const isCustomRole = (r: string): r is `custom:${string}` => /^custom:[a-z0-9]{6,40}$/.test(r);
export const customRoleToken = (id: string) => `custom:${id}` as const;
export const ROLE_LABEL: Record<BuiltinRole, string> = {
  ADMIN: "Workspace admin",
  OWNER: "Owner",
  DESIGNER: "Designer",
  REVIEWER: "Approver",
  APPROVER: "Approver",
  SIGNATORY: "Approver",
  VIEWER: "Viewer",
  GUEST: "Guest reviewer",
};
export const ROLE_DESCRIPTION: Record<BuiltinRole, string> = {
  ADMIN: "Full workspace administration, including members, settings, projects, reviews, approvals and signatures.",
  OWNER: "Creates and manages every project they can see: settings, versions, restricting access, archiving. Cannot approve without the Approver role.",
  DESIGNER: "Creates and edits every project they can see; submits for review, comments, exports and publishes library parts.",
  REVIEWER: "Reviews assigned versions and approves them. An approval is the approver's electronic signature; at least two approvals release a version.",
  APPROVER: "Reviews assigned versions and approves them. An approval is the approver's electronic signature; at least two approvals release a version.",
  SIGNATORY: "Reviews assigned versions and approves them. An approval is the approver's electronic signature; at least two approvals release a version.",
  VIEWER: "Opens and exports every project they can see; cannot comment, edit, review, approve or sign.",
  GUEST: "External or limited reviewer who can comment only on specifically shared work.",
};
export const parseRoles = (s: string | null | undefined): Role[] =>
  (s ?? "")
    .split(",")
    .map((r) => r.trim())
    .map((r) => (isCustomRole(r) ? r : r.toUpperCase()))
    .map((r) => ((LEGACY_ROLES as readonly string[]).includes(r) ? "APPROVER" : r))
    .filter((r, i, all): r is Role => (isCustomRole(r) || (ROLES as readonly string[]).includes(r)) && all.indexOf(r) === i);
export const joinRoles = (r: Iterable<string>) => [...new Set(r)].join(",");

/**
 * Permissions. A role is a named set of these; roles are assigned once per workspace and apply to
 * every project the person can see (lib/access › projectScope). Nothing is granted per project:
 * a project's access list only narrows who can see a restricted project.
 */
export type Action =
  | "workspace.admin" // settings, members, roles, templates, approval rules — everything
  | "audit.view" // workspace audit log
  | "project.view" // open projects, drawings, versions, documents
  | "project.create"
  | "project.edit" // edit working versions
  | "project.manage" // project settings, start / recall versions, release, variants
  | "project.export"
  | "project.share" // restrict a project and manage its access list
  | "project.archive" // archive / restore
  | "project.delete" // delete permanently (never projects with released records unless the workspace allows it)
  | "review.comment"
  | "review.decide" // request changes / reject in reviews they are assigned to
  | "review.approve" // approve (= sign) in reviews they are assigned to
  | "signature.request"
  | "sign"
  | "library.view" // browse and place organization components
  | "library.publish"
  | "library.approve"
  | "mcp.use" // connect AI assistants (MCP) with a read-only token
  | "mcp.edit"; // ... with a token that may change working drafts (still limited by project.edit)

export type PermissionInfo = { id: Action; label: string; hint: string; /** never granted to external partners' roles */ internal?: boolean };
/** the permission catalog, grouped — the rows of Administration → Roles */
export const PERMISSION_GROUPS: { group: string; items: PermissionInfo[] }[] = [
  {
    group: "Projects",
    items: [
      { id: "project.view", label: "View projects", hint: "Open projects, drawings, versions and documents" },
      { id: "project.create", label: "Create & import projects", hint: "New projects, .qet / .volt imports", internal: true },
      { id: "project.edit", label: "Edit drawings", hint: "Change working (draft) versions" },
      { id: "project.manage", label: "Manage projects", hint: "Project settings, start and recall versions, variants, release" },
      { id: "project.export", label: "Export", hint: "PDF, DXF, QElectroTech, wire lists, BOM" },
      { id: "project.share", label: "Restrict access", hint: "Make a project restricted and choose who can see it", internal: true },
      { id: "project.archive", label: "Archive & restore", hint: "Archived projects are read-only", internal: true },
      { id: "project.delete", label: "Delete projects", hint: "Permanent; projects with released versions are protected by the workspace policy", internal: true },
    ],
  },
  {
    group: "Review & release",
    items: [
      { id: "review.comment", label: "Comment", hint: "Comment on drawings and reviews" },
      { id: "signature.request", label: "Submit for review", hint: "Send a version to reviewers and approvers" },
      { id: "review.decide", label: "Review", hint: "Request changes or reject in reviews they are assigned to" },
      { id: "review.approve", label: "Approve & sign", hint: "The formal approval, signed with their typed name; counts toward release" },
    ],
  },
  {
    group: "Component library",
    items: [
      { id: "library.view", label: "Use the library", hint: "Browse and place organization components" },
      { id: "library.publish", label: "Publish components", hint: "Create and submit components to the organization library", internal: true },
      { id: "library.approve", label: "Approve components", hint: "Approve components for organization-wide use", internal: true },
    ],
  },
  {
    group: "AI assistants (MCP)",
    items: [
      { id: "mcp.use", label: "Connect AI (read)", hint: "Personal access tokens that read, check and comment — never more than the person may do" },
      { id: "mcp.edit", label: "Connect AI (edit)", hint: "Tokens that may also change working drafts the person may edit" },
    ],
  },
  {
    group: "Workspace",
    items: [
      { id: "audit.view", label: "View audit log", hint: "Every workspace and project event", internal: true },
      { id: "workspace.admin", label: "Administer workspace", hint: "Settings, members, roles, approval rules, templates — only the Admin role", internal: true },
    ],
  },
];
export const ALL_ACTIONS: Action[] = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.id));
export const PERMISSION: Record<Action, PermissionInfo> = Object.fromEntries(PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i]))) as Record<Action, PermissionInfo>;

/** Role → allowed actions. These roles are assigned once at workspace level. */
export const ROLE_ACTIONS: Record<BuiltinRole, Action[]> = {
  ADMIN: ALL_ACTIONS,
  OWNER: ["project.view", "project.create", "project.edit", "project.manage", "project.export", "project.share", "project.archive", "review.comment", "signature.request", "library.view", "library.publish", "mcp.use", "mcp.edit"],
  DESIGNER: ["project.view", "project.create", "project.edit", "project.export", "review.comment", "signature.request", "library.view", "library.publish", "mcp.use", "mcp.edit"],
  REVIEWER: ["project.view", "project.export", "review.comment", "review.decide", "review.approve", "sign", "library.view", "mcp.use"],
  APPROVER: ["project.view", "project.export", "review.comment", "review.decide", "review.approve", "sign", "library.view", "mcp.use"],
  SIGNATORY: ["project.view", "project.export", "review.comment", "review.decide", "review.approve", "sign", "library.view", "mcp.use"],
  VIEWER: ["project.view", "project.export", "library.view", "mcp.use"],
  GUEST: ["review.comment"],
};

export function rolesAllow(roles: Role[], a: Action): boolean {
  return roles.some((r) => (isCustomRole(r) ? customActions.get(r.slice(7)) : ROLE_ACTIONS[r])?.includes(a));
}

/** every action the roles grant (for "what can I do" summaries) */
export function actionsOf(roles: Role[]): Action[] {
  return ALL_ACTIONS.filter((a) => rolesAllow(roles, a));
}

/* ------------------------------------------------------------------ */
/* Custom roles                                                        */
/* ------------------------------------------------------------------ */

/**
 * Custom roles are admin-defined sets of permissions. INTERNAL roles are for organization members
 * and may hold any permission except workspace administration (only the Admin role). EXTERNAL roles
 * are for partners outside the organization: they work only on projects assigned to them and never
 * create, restrict, archive or delete projects, publish or approve library parts or read the audit log.
 */
export type RoleAudience = "INTERNAL" | "EXTERNAL";
export const CUSTOM_ROLE_ACTIONS: PermissionInfo[] = PERMISSION_GROUPS.flatMap((g) => g.items).filter((i) => !i.internal);
export const CUSTOM_ALLOWED = new Set<Action>(CUSTOM_ROLE_ACTIONS.map((a) => a.id));
export const INTERNAL_ALLOWED = new Set<Action>(ALL_ACTIONS.filter((a) => a !== "workspace.admin"));
export const allowedFor = (audience: RoleAudience) => (audience === "INTERNAL" ? INTERNAL_ALLOWED : CUSTOM_ALLOWED);
export const cleanRoleActions = (a: string[], audience: RoleAudience): Action[] => [...new Set(a)].filter((x): x is Action => allowedFor(audience).has(x as Action));

/** custom role id → actions; filled by lib/customroles (server) on every request */
const customActions = new Map<string, Action[]>();
export function setCustomRoleActions(list: { id: string; actions: string; audience?: string }[]) {
  customActions.clear();
  for (const r of list) {
    const allowed = allowedFor(r.audience === "INTERNAL" ? "INTERNAL" : "EXTERNAL");
    customActions.set(r.id, r.actions.split(",").map((a) => a.trim()).filter((a): a is Action => allowed.has(a as Action)));
  }
}
