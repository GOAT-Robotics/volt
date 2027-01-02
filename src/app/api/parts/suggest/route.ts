import { route } from "@/lib/api";
import { apiCtx } from "@/lib/session";
import { partsToAdd } from "@/lib/parts";

export const runtime = "nodejs";

/** part numbers in drawings that are not in the parts list yet, spellings grouped */
export const GET = route(async () => partsToAdd(await apiCtx()));
