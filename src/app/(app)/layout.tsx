import { can, requireCtx } from "@/lib/session";
import { roleNames } from "@/lib/customroles";
import { AppShell } from "@/components/shell/AppShell";
import { db } from "@/lib/db";
import { mayReadParts } from "@/lib/parts";
import { erpOn } from "@/lib/erp";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const pendingReviews = await db.reviewAssignment.count({
    where: { decision: "PENDING", review: { status: "OPEN" }, OR: [{ userId: ctx.user.id }, { groupId: { in: ctx.user.groups.length ? ctx.user.groups : ["-"] } }] },
  });
  const pendingSigs = await db.signature.count({ where: { signatoryId: ctx.user.id, status: "REQUESTED" } });
  return (
    <AppShell
      inboxCount={pendingReviews + pendingSigs}
      user={{
        name: ctx.user.name,
        email: ctx.user.email,
        roles: roleNames(ctx.roles),
        // no workspace role and no project yet: nothing to browse (library included); external partners only with "library.view"
        library: !ctx.user.isGuest && (ctx.roles.some((r) => r !== "GUEST") || ctx.projectAccess) && (!ctx.user.external || can(ctx, "library.view")),
        parts: mayReadParts(ctx),
        erp: mayReadParts(ctx) && erpOn(),
        isAdmin: ctx.roles.includes("ADMIN"),
        workspace: ctx.workspace.name,
        workspaceId: ctx.workspace.id,
        workspaces: ctx.workspaces,
        mcp: ctx.settings.mcp.enabled && can(ctx, "mcp.use"),
        audit: can(ctx, "audit.view"),
      }}
    >
      {children}
    </AppShell>
  );
}
