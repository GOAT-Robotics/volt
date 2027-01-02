import { requireCtx } from "@/lib/session";
import { mayReadParts } from "@/lib/parts";
import { erpOn, erpParts } from "@/lib/erp";
import { Forbidden } from "@/components/volt/common";
import { ErpView } from "./ErpView";

export const metadata = { title: "ERP stock" };

/** Stock and orders of the parts used in drawings, as the ERP sent them. */
export default async function ErpPage() {
  const ctx = await requireCtx();
  if (!mayReadParts(ctx) || !erpOn()) return <Forbidden>{erpOn() ? "ERP stock is for members of the organization." : "The ERP connection is off."}</Forbidden>;
  return <ErpView parts={await erpParts()} />;
}
