/**
 * What a drawing should have before it is released, as a checklist: open check errors, parts without a
 * part number, wires without a number or size. An admin sets for each point whether it is off, a warning
 * or stops the version from being submitted (settings.releaseChecks).
 */
import type { Doc } from "./model";
import { buildBom, compactRefs } from "./bom";
import { LAYOUT_CODES, runChecks, splitAccepted, type AcceptedFinding } from "./findings";
import type { PartIndex } from "./parts";
import { buildHarness } from "./harness";
import { RELEASE_CHECKS, type CheckMode, type ReleaseCheckId, type ReleaseChecks } from "./release-checks";

export * from "./release-checks";

export type ChecklistItem = {
  id: ReleaseCheckId;
  label: string;
  mode: Exclude<CheckMode, "off">;
  ok: boolean;
  /** how many are missing, of how many */
  count: number;
  total: number;
  /** "48 of 72 BOM lines have no part number" */
  text: string;
  /** what is concerned, the first ones */
  examples: string[];
  /** wire / component ids concerned (to show them on the drawing) */
  ids: string[];
};
export type Checklist = { items: ChecklistItem[]; accepted: AcceptedFinding[] };

const s = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

export function releaseChecklist(doc: Doc, modes: ReleaseChecks, o: { accepted?: AcceptedFinding[]; parts?: PartIndex } = {}): Checklist {
  const items: ChecklistItem[] = [];
  const label = (id: ReleaseCheckId) => RELEASE_CHECKS.find((c) => c.id === id)!.label;
  const add = (id: ReleaseCheckId, count: number, total: number, text: string, examples: string[], ids: string[] = []) => {
    const mode = modes[id];
    if (mode !== "off") items.push({ id, label: label(id), mode, ok: count === 0, count, total, text, examples: examples.slice(0, 8), ids: ids.slice(0, 500) });
  };
  const accepted = o.accepted ?? [];
  let used: AcceptedFinding[] = [];
  {
    const all = runChecks(doc, { skip: LAYOUT_CODES, parts: o.parts });
    const { open, accepted: done } = splitAccepted(all, accepted);
    const keys = new Set(done.map((f) => f.key));
    used = accepted.filter((a) => keys.has(a.key));
    for (const [id, level] of [["errors", "error"], ["warnings", "warning"]] as const) {
      const list = open.filter((f) => f.level === level);
      add(id, list.length, list.length, `${list.length} open ${s(list.length, level)}`, list.map((f) => f.message), list.flatMap((f) => f.ids.slice(0, 1)));
    }
  }
  if (modes.partNumbers !== "off" || modes.approvedParts !== "off") {
    const bom = buildBom(doc, { parts: o.parts });
    const what = (r: (typeof bom.rows)[number]) => `${compactRefs(r.refs) || "(no reference)"} ${r.name}`.trim();
    const none = bom.rows.filter((r) => !r.partNumber);
    add("partNumbers", none.length, bom.rows.length, `${none.length} of ${bom.rows.length} BOM ${s(bom.rows.length, "line")} without a part number`, none.map(what), none.flatMap((r) => r.ids ?? []));
    const bad = bom.rows.filter((r) => r.partNumber && r.part?.status !== "APPROVED");
    add("approvedParts", bad.length, bom.rows.length, `${bad.length} ${s(bad.length, "part")} not approved in the parts list`, bad.map((r) => `${r.partNumber}${r.part ? ` (${r.part.status.toLowerCase()})` : " (not in the list)"}`), bad.flatMap((r) => r.ids ?? []));
  }
  if (modes.wireNumbers !== "off" || modes.wireSizes !== "off" || modes.wireLengths !== "off") {
    // the wires somebody cuts, as in the harness pack: one wire, however many sheets it is drawn on
    const wires = buildHarness(doc).wires;
    const name = (w: (typeof wires)[number]) => `${w.number || "Unnumbered wire"} ${w.a.address} – ${w.b.address}`;
    const wireCheck = (id: ReleaseCheckId, what: string, missing: typeof wires) => add(id, missing.length, wires.length, `${missing.length} of ${wires.length} ${s(wires.length, "wire")} without a ${what}`, missing.map(name), missing.flatMap((w) => w.wireIds));
    wireCheck("wireNumbers", "number", wires.filter((w) => !w.number));
    wireCheck("wireSizes", "cross-section", wires.filter((w) => !w.section));
    wireCheck("wireLengths", "length", wires.filter((w) => w.length === null));
  }
  return { items, accepted: used };
}

export const checklistBlockers = (c: Checklist) => c.items.filter((i) => !i.ok && i.mode === "block");
export const checklistWarnings = (c: Checklist) => c.items.filter((i) => !i.ok && i.mode === "warn");
