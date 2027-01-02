/**
 * Which terminals of a switching or protective device belong together: the two ends of its coil, the
 * two sides of one contact or pole. Read from the terminal marking (IEC 60947-1 / EN 50005):
 *
 *   A1-A2            coil
 *   1-2, 3-4, 5-6    main poles ("1/L1", "2/T1", "IN.1", "OUT.2" read the same way); L1-T1; R1-R2
 *   13-14, 21-22     contact: tens = position, units 1-2 NC, 3-4 NO, 5-6 / 7-8 with special function
 *   11-12-14         changeover: 11 common, 12 NC, 14 NO
 *
 * Used by the rule check (a conductor joining two different groups is ordinary wiring, one joining both
 * sides of the same group bypasses it) and by the load calculation (current passes through a group).
 */
import type { ElementDef, PinDef } from "./model";

export type TerminalGroup = { key: string; kind: "coil" | "pole" | "contact"; pins: string[] };

type Mark = { base: string; kind: TerminalGroup["kind"]; unit: number };

function markOf(p: Pick<PinDef, "number" | "name">): Mark | null {
  for (const raw of [p.number, p.name]) {
    const t = (raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
    if (!t) continue;
    let m = /^A([12])$/.exec(t);
    if (m) return { base: "coil", kind: "coil", unit: Number(m[1]) };
    m = /^(\d)(\d)$/.exec(t);
    if (m && m[2] !== "0" && m[2] !== "9") return { base: `c${m[1]}`, kind: "contact", unit: Number(m[2]) };
    m = /^(?:IN|OUT)[.\-_ ]?(\d)$/.exec(t) ?? /^(\d)(?:\/[LT]\d)?$/.exec(t);
    if (m && m[1] !== "0") return { base: `p${Math.ceil(Number(m[1]) / 2)}`, kind: "pole", unit: Number(m[1]) };
    m = /^([LT])([1-4])$/.exec(t);
    if (m) return { base: `lt${m[2]}`, kind: "pole", unit: m[1] === "L" ? 1 : 2 };
    m = /^R(\d)$/.exec(t);
    if (m && m[1] !== "0") return { base: `r${Math.ceil(Number(m[1]) / 2)}`, kind: "pole", unit: Number(m[1]) };
  }
  return null;
}

const cache = new WeakMap<ElementDef, TerminalGroup[]>();

/** the coil, poles and contacts of a device that its terminal marking shows (empty: not marked that way) */
export function terminalGroups(def: ElementDef): TerminalGroup[] {
  const hit = cache.get(def);
  if (hit && hit.reduce((n, g) => n + g.pins.length, 0) <= def.pins.length) return hit;
  const by = new Map<string, { mark: Mark; id: string }[]>();
  for (const p of def.pins) {
    const mark = markOf(p);
    if (mark) by.set(mark.base, [...(by.get(mark.base) ?? []), { mark, id: p.id }]);
  }
  const out: TerminalGroup[] = [];
  for (const [base, list] of by) {
    if (list[0].mark.kind !== "contact") {
      out.push({ key: base, kind: list[0].mark.kind, pins: list.map((x) => x.id) });
      continue;
    }
    const units = new Set(list.map((x) => x.mark.unit));
    // 11-12-14 is one changeover contact; 11-12 next to 13-14 are two
    const changeover = !units.has(3) && units.has(1) && units.has(4);
    const sub = (u: number) => (changeover && u <= 4 ? "co" : String(Math.ceil(u / 2)));
    const split = new Map<string, string[]>();
    for (const x of list) split.set(sub(x.mark.unit), [...(split.get(sub(x.mark.unit)) ?? []), x.id]);
    for (const [k, pins] of split) out.push({ key: `${base}.${k}`, kind: "contact", pins });
  }
  cache.set(def, out);
  return out;
}

/**
 * Do these terminals of one device sit on different coils / contacts / poles, so that joining them is
 * ordinary wiring (self-hold A1-13, a common rail to A2 and 11, poles in parallel 1-3)? Only for devices
 * marked as relays, contactors or breakers; null when the marking does not tell.
 */
export function joinsDifferentGroups(def: ElementDef, pinIds: string[]): boolean | null {
  const groups = terminalGroups(def);
  if (!groups.some((g) => g.kind === "coil") && groups.length < 2) return null;
  const of = pinIds.map((id) => groups.find((g) => g.pins.includes(id))?.key);
  if (of.some((k) => k === undefined)) return null;
  return new Set(of).size === of.length;
}
