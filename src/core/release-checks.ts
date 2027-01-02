/** The points of the release checklist and how an admin sets them (no other imports: used by settings and admin pages). */

export type CheckMode = "off" | "warn" | "block";
export type ReleaseCheckId = "errors" | "warnings" | "partNumbers" | "approvedParts" | "wireNumbers" | "wireSizes" | "wireLengths";
export type ReleaseChecks = Record<ReleaseCheckId, CheckMode>;

export const RELEASE_CHECKS: { id: ReleaseCheckId; label: string; hint: string }[] = [
  { id: "errors", label: "No open check errors", hint: "Errors of the electrical rule check and the drawing checks. Accepted findings do not count." },
  { id: "warnings", label: "No open check warnings", hint: "Warnings of the same checks. Usually left off or as a warning." },
  { id: "partNumbers", label: "Every BOM line has a part number", hint: "Parts purchasing cannot order otherwise. Components with Bill of materials off do not count." },
  { id: "approvedParts", label: "Every part is approved in the parts list", hint: "Part numbers that are not in the parts list, or not approved there, or obsolete." },
  { id: "wireNumbers", label: "Every wire has a number", hint: "Needed for wire labels and the harness pack." },
  { id: "wireSizes", label: "Every wire has a cross-section", hint: "Without it the size against the fuse cannot be checked." },
  { id: "wireLengths", label: "Every wire has a length", hint: "Needed for the cut list and the voltage-drop check." },
];
/** nothing stops a release until an admin decides so */
export const DEFAULT_RELEASE_CHECKS: ReleaseChecks = { errors: "warn", warnings: "off", partNumbers: "warn", approvedParts: "off", wireNumbers: "warn", wireSizes: "warn", wireLengths: "off" };

export function parseReleaseChecks(v: unknown): ReleaseChecks {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_RELEASE_CHECKS };
  for (const { id } of RELEASE_CHECKS) if (o[id] === "off" || o[id] === "warn" || o[id] === "block") out[id] = o[id];
  return out;
}
