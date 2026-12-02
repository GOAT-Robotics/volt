import type { Metadata } from "next";
import { requireCtx } from "@/lib/session";
import { db, J } from "@/lib/db";
import { isAdmin } from "@/lib/access";
import { customRoleToken, parseRoles } from "@/lib/roles";
import { approversOf } from "@/lib/approvals";
import { parseTemplateContent } from "@/lib/templates";
import { normalizeStyles, parseHistory } from "@/lib/styletemplates";
import { Forbidden } from "@/components/volt/common";
import { standardTitleBlocks } from "@/lib/titleblocks";
import { aiEnabled, aiModel } from "@/lib/ai/openai";
import { AdminView, type AdminData } from "./AdminView";
import { listExternal } from "@/lib/external";
import { mailConfigured } from "@/lib/mail";

export const metadata: Metadata = { title: "Administration" };

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const ctx = await requireCtx();
  if (!isAdmin(ctx)) return <Forbidden title="Administrators only">Workspace administration is limited to users with the Admin role.</Forbidden>;
  const { tab } = await searchParams;
  const wsId = ctx.workspace.id;
  const [members, groups, styles, templates, versions, autosaves, inactive, layouts, standard] = await Promise.all([
    db.membership.findMany({ where: { workspaceId: wsId, user: { external: false } }, include: { user: true } }),
    db.groupMapping.findMany({ where: { workspaceId: wsId }, orderBy: { displayName: "asc" } }),
    db.styleTemplate.findMany({ where: { workspaceId: wsId }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    db.projectTemplate.findMany({ where: { workspaceId: wsId }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    db.version.findMany({ where: { project: { workspaceId: wsId } }, select: { id: true, label: true, status: true, project: { select: { name: true } } }, orderBy: [{ project: { name: "asc" } }, { seq: "desc" }], take: 500 }),
    db.autosave.count({ where: { version: { project: { workspaceId: wsId } }, createdAt: { lt: new Date(Date.now() - ctx.settings.retention.deleteAutosavesAfterDays * 86400_000) } } }),
    ctx.settings.retention.archiveAfterDays ? db.project.count({ where: { workspaceId: wsId, state: "ACTIVE", updatedAt: { lt: new Date(Date.now() - ctx.settings.retention.archiveAfterDays * 86400_000) } } }) : Promise.resolve(0),
    db.titleBlockLayout.findMany({ where: { workspaceId: wsId }, omit: { xml: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    standardTitleBlocks(),
  ]);
  const [external, customRoles, projects] = await Promise.all([
    listExternal(wsId),
    db.customRole.findMany({ where: { workspaceId: wsId }, orderBy: { name: "asc" } }),
    db.project.findMany({ where: { workspaceId: wsId }, select: { id: true, name: true, state: true }, orderBy: { name: "asc" } }),
  ]);
  // approval rules: the people's names (and whether they may still approve)
  const ruleIds = [...new Set([...ctx.settings.approvalRules.steps.flatMap((s) => s.userIds), ...ctx.settings.approvalRules.defaultReviewers])];
  const ruleUsers = new Map((await db.user.findMany({ where: { id: { in: ruleIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const okApprovers = await approversOf(wsId, ruleIds);
  const allMems = await db.membership.findMany({ where: { workspaceId: wsId }, select: { roles: true } });
  const data: AdminData = {
    meId: ctx.user.id,
    workspaceName: ctx.workspace.name,
    settings: ctx.settings,
    members: members
      .map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, roles: parseRoles(m.roles), source: m.source, disabled: m.user.disabled, isGuest: m.user.isGuest, lastLoginAt: m.user.lastLoginAt?.toISOString() ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    groups: groups.map((g) => ({ id: g.id, entraGroupId: g.entraGroupId, displayName: g.displayName, roles: parseRoles(g.roles) })),
    styleTemplates: styles.map((t) => ({ id: t.id, name: t.name, version: t.version, status: t.status, isDefault: t.isDefault, updatedAt: t.updatedAt.toISOString(), styles: normalizeStyles(J.parse(t.styles, {})), history: parseHistory(t.history).map(({ styles: _s, content: _c, ...h }) => h) })),
    projectTemplates: templates.map((t) => {
      const c = parseTemplateContent(t.content);
      return { id: t.id, name: t.name, description: t.description, version: t.version, status: t.status, isDefault: t.isDefault, updatedAt: t.updatedAt.toISOString(), content: { ...c, doc: null }, seedPages: c.doc?.pages.length ?? 0, history: parseHistory(t.history).map(({ styles: _s, content: _c, ...h }) => h) };
    }),
    titleBlockLayouts: layouts.map((t) => ({ id: t.id, name: t.name, version: t.version, status: t.status, isDefault: t.isDefault, updatedAt: t.updatedAt.toISOString(), history: parseHistory(t.history).map(({ styles: _s, content: _c, ...h }) => h) })),
    standardTitleBlocks: standard.map((t) => t.name),
    versions: versions.map((v) => ({ id: v.id, label: `${v.project.name} — v${v.label} (${v.status.toLowerCase().replace("_", " ")})` })),
    retention: { autosavesDue: autosaves, projectsDue: inactive },
    entraEnabled: !!process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
    aiModel: aiEnabled() ? aiModel() : null,
    external,
    customRoles: customRoles.map((r) => ({ id: r.id, name: r.name, description: r.description, audience: r.audience === "INTERNAL" ? "INTERNAL" : "EXTERNAL", actions: r.actions.split(",").filter(Boolean), users: allMems.filter((m) => parseRoles(m.roles).includes(customRoleToken(r.id))).length })),
    approvalRules: {
      steps: ctx.settings.approvalRules.steps.map((s) => ({ id: s.id, name: s.name, people: s.userIds.map((u) => ({ id: u, name: ruleUsers.get(u) ?? "Unknown", ok: okApprovers.has(u) })) })),
      defaultReviewers: ctx.settings.approvalRules.defaultReviewers.map((u) => ({ id: u, name: ruleUsers.get(u) ?? "Unknown" })),
    },
    projects: projects.map((p) => ({ id: p.id, name: p.name, archived: p.state !== "ACTIVE" })),
    mailConfigured: mailConfigured(),
  };
  return <AdminView data={data} initialTab={tab ?? "general"} />;
}
