import { route } from "@/lib/api";
import { assertErp, erpVersions } from "@/lib/erp";

export const dynamic = "force-dynamic";
/** Released versions, for the ERP (key of VOLT_ERP_KEY). */
export const GET = route(async (req) => {
  assertErp(req);
  return erpVersions();
});
