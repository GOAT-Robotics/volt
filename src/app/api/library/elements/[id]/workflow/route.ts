import { z } from "zod";
import { route, body } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { assertMember, loadElement } from "@/lib/library/access";
import { libraryWorkflow, WORKFLOW_ACTIONS } from "@/lib/library/workflow";

export const runtime = "nodejs";

const Body = z.object({
  action: z.enum(WORKFLOW_ACTIONS),
  reason: z.string().max(2000).optional(),
});

/** Library workflow (publish, approve, reject, deprecate, undeprecate, withdraw): see lib/library/workflow.ts */
export const POST = route<{ id: string }>(async (req, { params }) => {
  const ctx = await apiCtx();
  assertMember(ctx);
  const { id } = await params;
  const a = await loadElement(ctx, id);
  const b = await body(req, Body);
  return { id, status: await libraryWorkflow(ctx, a, b.action, b.reason) };
});
