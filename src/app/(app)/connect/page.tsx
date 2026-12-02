import type { Metadata } from "next";
import { headers } from "next/headers";
import { can, requireCtx } from "@/lib/session";
import { Forbidden } from "@/components/volt/common";
import { db } from "@/lib/db";
import { tokenDto } from "@/lib/mcp/tokens";
import { TOOLS } from "@/lib/mcp/tools";
import { ConnectView } from "./ConnectView";

export const metadata: Metadata = { title: "Connect AI" };

export default async function ConnectPage() {
  const ctx = await requireCtx();
  if (!can(ctx, "mcp.use")) return <Forbidden title="AI assistants are not part of your role">Ask a workspace admin for a role that includes “Connect AI”.</Forbidden>;
  const rows = await db.apiToken.findMany({ where: { userId: ctx.user.id, workspaceId: ctx.workspace.id, revokedAt: null }, orderBy: { createdAt: "desc" } });
  const h = await headers();
  const env = (process.env.APP_URL ?? process.env.AUTH_URL ?? "").replace(/\/$/, "");
  const origin = env || `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  return (
    <ConnectView
      url={`${origin}/api/mcp`}
      enabled={ctx.settings.mcp.enabled}
      allowEdits={ctx.settings.mcp.allowEdits}
      canEdit={can(ctx, "mcp.edit")}
      workspace={ctx.workspace.name}
      tokens={rows.map(tokenDto)}
      tools={TOOLS.map((t) => ({ name: t.name, title: t.title, access: t.access, area: t.area }))}
    />
  );
}
