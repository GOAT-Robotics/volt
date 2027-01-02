import { route } from "@/lib/api";
import { apiCtx, assertCan } from "@/lib/session";
import { erpCodes } from "@/lib/erp";

export const dynamic = "force-dynamic";
/** Product codes of the ERP for "New project". Empty while the ERP connection is off. */
export const GET = route(async () => {
  const ctx = await apiCtx();
  assertCan(ctx, "project.create");
  return { codes: await erpCodes(ctx.workspace.id) };
});
