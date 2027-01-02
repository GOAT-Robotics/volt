import { body, route } from "@/lib/api";
import { assertErp, ErpCodesBody, takeErpCodes } from "@/lib/erp";

export const dynamic = "force-dynamic";
/** The product codes, kept in the ERP. */
export const PUT = route(async (req) => {
  assertErp(req);
  return takeErpCodes(await body(req, ErpCodesBody));
});
