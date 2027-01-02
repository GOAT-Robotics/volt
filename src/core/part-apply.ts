/** Parts list ↔ drawing: which components are written differently from the parts list, and writing them the agreed way. */
import type { Doc, ElemInst } from "./model";
import { naturalCompare } from "./bom";
import { matchPart, partInfo, type Part, type PartIndex } from "./parts";
import { isReportDef } from "./reports";

export type PartLine = {
  /** the part number as the drawing writes it ("" = none) */
  text: string;
  manufacturer: string;
  name: string;
  refs: string[];
  ids: string[];
  part: Part | null;
  /** exact: only the spelling / manufacturer differs · similar: check it is the same part */
  how: "exact" | "similar" | null;
  /** already written the agreed way */
  ok: boolean;
};

const val = (doc: Doc, e: ElemInst, k: string) => (e.info[k] ?? doc.defs[e.defId]?.info[k] ?? "").trim();

/** components with a part number, one line per spelling, those to fix first */
export function partLines(doc: Doc, index: PartIndex): PartLine[] {
  const by = new Map<string, PartLine>();
  for (const page of doc.pages) {
    if (page.archived) continue;
    for (const e of page.elements) {
      const def = doc.defs[e.defId];
      const text = val(doc, e, "manufacturer_reference");
      if (!text || !def || isReportDef(def)) continue;
      const manufacturer = val(doc, e, "manufacturer");
      const k = `${text}|${manufacturer}`;
      const ref = e.info.label?.trim() || def.name;
      const hit = by.get(k);
      if (hit) {
        hit.ids.push(e.id);
        if (!hit.refs.includes(ref)) hit.refs.push(ref);
        continue;
      }
      const m = matchPart(index, text);
      by.set(k, { text, manufacturer, name: val(doc, e, "description") || def.name, refs: [ref], ids: [e.id], part: m?.part ?? null, how: m?.how ?? null, ok: !!m && m.part.partNumber === text && (!m.part.manufacturer || m.part.manufacturer === manufacturer) });
    }
  }
  const rank = (l: PartLine) => (l.ok ? 2 : l.part ? 0 : 1);
  for (const l of by.values()) l.refs.sort(naturalCompare);
  return [...by.values()].sort((a, b) => rank(a) - rank(b) || naturalCompare(a.refs[0] ?? "", b.refs[0] ?? ""));
}

/** Give components a part: its number, manufacturer and supplier; the rating only where none is written. */
export function applyPart(doc: Doc, ids: Iterable<string>, part: Part): number {
  const want = new Set(ids);
  const info = partInfo(part);
  let n = 0;
  for (const page of doc.pages)
    for (const e of page.elements) {
      if (!want.has(e.id)) continue;
      let changed = false;
      for (const [k, v] of Object.entries(info)) {
        if (k === "rating" && val(doc, e, "rating")) continue;
        if (val(doc, e, k) !== v) ((e.info[k] = v), (changed = true));
      }
      if (changed) n++;
    }
  return n;
}
