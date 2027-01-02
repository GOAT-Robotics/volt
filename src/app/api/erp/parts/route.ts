import { body, route } from "@/lib/api";
import { assertErp, ErpPartsBody, takeErpParts } from "@/lib/erp";

export const dynamic = "force-dynamic";
/** Stock, orders and cost of the parts used in drawings, sent by the ERP. */
export const PUT = route(async (req) => {
  assertErp(req);
  return takeErpParts(await body(req, ErpPartsBody));
});
