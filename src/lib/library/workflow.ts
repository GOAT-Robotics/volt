/**
 * The library approval workflow, shared by the web app (POST /api/library/elements/{id}/workflow)
 * and the MCP server (library_workflow):
 *  publish     → ORG + (PENDING_APPROVAL | APPROVED | PUBLISHED) depending on policy and role
 *  approve     → APPROVED (approvers)            reject → DRAFT with reason (approvers)
 *  deprecate   → DEPRECATED (admins/approvers)   undeprecate → APPROVED/PUBLISHED
 *  withdraw    → owner cancels a pending approval request (back to DRAFT)
 */
import "server-only";
import { HttpError, type Ctx } from "@/lib/session";
import { db, J } from "@/lib/db";
import { audit } from "@/lib/audit";
import { notify, rows, when } from "@/lib/notify";
import { APPROVED_REV_KEY, REJECT_KEY, publishToOrg, type Access } from "./access";

export const WORKFLOW_ACTIONS = ["publish", "approve", "reject", "deprecate", "undeprecate", "withdraw"] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];

const categoryPath = (c: string) => c.split("/").map((s) => s.replace(/^\d+_/, "")).filter(Boolean).join(" › ");

/** `via`: how the action was made when not in the web app (e.g. "mcp: <token name>") — kept in the audit log. */
export async function libraryWorkflow(ctx: Ctx, a: Access, action: WorkflowAction, reason?: string, via?: string): Promise<string> {
  const el = a.el;
  const id = el.id;
  const meta = J.parse<Record<string, unknown>>(el.meta, {});
  const thing = el.kind === "BLOCK" ? "block" : "component";
  const by = via ? { via } : {};
  let status = el.status;

  switch (action) {
    case "publish": {
      if (!a.canManage) throw new HttpError(403, "Only the owner can publish this element");
      if (el.status === "PENDING_APPROVAL") throw new HttpError(409, "Already awaiting approval");
      if (el.visibility === "ORG" && (el.status === "APPROVED" || el.status === "PUBLISHED")) throw new HttpError(409, "Already published to the organization");
      status = await publishToOrg(ctx, el);
      await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: status === "PENDING_APPROVAL" ? "library.submit" : "library.publish", data: { id, name: el.name, revision: el.revision, status, ...by } });
      break;
    }
    case "approve": {
      if (!a.canApprove) throw new HttpError(403, "You are not a library approver");
      if (el.status !== "PENDING_APPROVAL") throw new HttpError(409, "This element is not awaiting approval");
      status = "APPROVED";
      meta[APPROVED_REV_KEY] = el.revision;
      delete meta[REJECT_KEY];
      await db.libraryElement.update({ where: { id }, data: { status, visibility: "ORG", approvedById: ctx.user.id, approvedAt: new Date(), meta: JSON.stringify(meta) } });
      await notify([el.ownerId].filter((u) => u !== ctx.user.id), {
        type: "library.approval",
        title: `Approved: ${el.name}`,
        body: `${ctx.user.name} approved “${el.name}” (rev ${el.revision}). It is now available to the whole organization.${reason ? `\n\n${reason}` : ""}`,
        details: rows(
          [el.kind === "BLOCK" ? "Block" : "Component", el.name],
          el.category && ["Category", categoryPath(el.category)],
          ["Revision", String(el.revision)],
          ["Approved by", ctx.user.name],
          ["On", when(new Date())],
          reason?.trim() && ["Comment", reason.trim()],
        ),
        link: `/library/${id}`,
        action: "Open the " + thing,
        workspaceId: ctx.workspace.id,
      });
      await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.approve", data: { id, name: el.name, revision: el.revision, comment: reason ?? null, ...by } });
      break;
    }
    case "reject": {
      if (!a.canApprove) throw new HttpError(403, "You are not a library approver");
      if (el.status !== "PENDING_APPROVAL") throw new HttpError(409, "This element is not awaiting approval");
      if (!reason?.trim()) throw new HttpError(400, "Please give a reason so the author can fix it");
      status = "DRAFT";
      meta[REJECT_KEY] = reason.trim();
      await db.libraryElement.update({ where: { id }, data: { status, meta: JSON.stringify(meta) } });
      await notify([el.ownerId].filter((u) => u !== ctx.user.id), {
        type: "library.approval",
        title: `Changes needed: ${el.name}`,
        body: `${ctx.user.name} did not approve “${el.name}” (rev ${el.revision}): ${reason.trim()}`,
        details: rows(
          [el.kind === "BLOCK" ? "Block" : "Component", el.name],
          el.category && ["Category", categoryPath(el.category)],
          ["Revision", String(el.revision)],
          ["Reviewed by", ctx.user.name],
          ["On", when(new Date())],
          ["What now", "It is back in draft. Make the changes and publish it to the organization again."],
        ),
        link: `/library/${id}`,
        action: "Open the " + thing,
        workspaceId: ctx.workspace.id,
      });
      await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.reject", data: { id, name: el.name, revision: el.revision, reason: reason.trim(), ...by } });
      break;
    }
    case "withdraw": {
      if (!a.canManage) throw new HttpError(403, "Only the owner can withdraw the request");
      if (el.status !== "PENDING_APPROVAL") throw new HttpError(409, "Nothing to withdraw");
      status = "DRAFT";
      await db.libraryElement.update({ where: { id }, data: { status } });
      await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "library.withdraw", data: { id, name: el.name, revision: el.revision, ...by } });
      break;
    }
    case "deprecate":
    case "undeprecate": {
      if (!a.canDeprecate) throw new HttpError(403, "Only administrators and library approvers can deprecate elements");
      if (action === "deprecate") {
        if (el.status === "DEPRECATED") throw new HttpError(409, "Already deprecated");
        status = "DEPRECATED";
        meta.__deprecatedFrom = el.status;
        if (reason) meta.deprecationNote = reason;
      } else {
        if (el.status !== "DEPRECATED") throw new HttpError(409, "Not deprecated");
        const from = String(meta.__deprecatedFrom ?? "");
        status = from === "APPROVED" || from === "PUBLISHED" || from === "DRAFT" ? from : el.approvedAt ? "APPROVED" : "PUBLISHED";
        delete meta.__deprecatedFrom;
        delete meta.deprecationNote;
      }
      await db.libraryElement.update({ where: { id }, data: { status, meta: JSON.stringify(meta) } });
      await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: `library.${action}`, data: { id, name: el.name, reason: reason ?? null, ...by } });
      break;
    }
  }
  return status;
}
