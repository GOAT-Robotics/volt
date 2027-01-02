import { z } from "zod";
import { body, route } from "@/lib/api";
import { assertErp, erpVersion, noteUse } from "@/lib/erp";

export const dynamic = "force-dynamic";
/** One released version with its bill of materials. */
export const GET = route<{ id: string }>(async (req, { params }) => {
  assertErp(req);
  return erpVersion((await params).id);
});
/** The ERP tells which product uses this version. */
export const PUT = route<{ id: string }>(async (req, { params }) => {
  assertErp(req);
  return noteUse((await params).id, (await body(req, z.object({ product: z.string().min(1).max(200) }))).product);
});
