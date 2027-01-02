import { requireCtx } from "@/lib/session";
import { mayReadParts } from "@/lib/parts";
import { Forbidden } from "@/components/volt/common";
import { PartsView } from "./PartsView";

export const metadata = { title: "Parts" };

export default async function PartsPage() {
  const ctx = await requireCtx();
  if (!mayReadParts(ctx)) return <Forbidden>The parts list is for members of the organization.</Forbidden>;
  return <PartsView />;
}
