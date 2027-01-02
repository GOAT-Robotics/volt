/**
 * The parts list: one record per purchased part, however drawings spell it.
 *
 * Drawings carry a part as text (part number, manufacturer), typed by different people:
 * "2966171", "PLC-RSC-24DC/21" and "PLC-RSC-24DC/21 (2966171)" are one relay. A part has one
 * agreed part number and any number of aliases (order number, type code, earlier spellings);
 * matching ignores case, spaces and punctuation and reads text that carries two numbers.
 */

export type PartStatus = "DRAFT" | "APPROVED" | "OBSOLETE";
export type Part = {
  id: string;
  partNumber: string;
  manufacturer: string;
  name: string;
  category: string;
  rating: string;
  supplier: string;
  supplierPartNumber: string;
  unit: string;
  price: number | null;
  currency: string;
  /** current drawn from its supply (A) — the load check's default for components with this part */
  loadA: number | null;
  /** crimp contact, ferrule or lug its wires get (harness pack) */
  termination: string;
  url: string;
  notes: string;
  aliases: string[];
  status: PartStatus;
};

/** a part number without case, spaces and punctuation: "PLC-RSC- 24DC/21" → "PLCRSC24DC21" */
export const partKey = (s: string | undefined | null): string =>
  (s ?? "")
    .normalize("NFKD")
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** a piece of text that can only be a part number on its own: long enough, with several digits */
const telling = (k: string) => k.length >= 6 && (k.match(/\d/g)?.length ?? 0) >= 3;

/**
 * The part numbers a text may stand for, the whole text first: "PLC-RSC-24DC/21 (2966171)" →
 * itself, what is inside and outside the brackets; "3037151 ST 4 RD" → itself, 3037151.
 */
export function partKeys(text: string | undefined | null): string[] {
  const raw = (text ?? "").trim();
  if (!raw) return [];
  const out = [partKey(raw)];
  const inside = [...raw.matchAll(/[([]([^)\]]+)[)\]]/g)].map((m) => m[1]);
  const outside = raw.replace(/[([][^)\]]*[)\]]/g, " ");
  if (inside.length) for (const t of [outside, ...inside]) if (telling(partKey(t))) out.push(partKey(t));
  for (const t of outside.split(/[\s,;|]+/)) if (t && telling(partKey(t)) && /^[\w./-]+$/.test(t)) out.push(partKey(t));
  return [...new Set(out.filter(Boolean))];
}

export type PartIndex = Map<string, Part>;
export function partIndex(parts: Part[]): PartIndex {
  const m: PartIndex = new Map();
  // a part's own number wins over another part's alias
  for (const p of parts) for (const a of p.aliases) if (partKey(a) && !m.has(partKey(a))) m.set(partKey(a), p);
  for (const p of parts) if (partKey(p.partNumber)) m.set(partKey(p.partNumber), p);
  return m;
}

/** exact: the agreed number or an alias; similar: part of the text is one (both numbers written together) */
export type PartMatch = { part: Part; how: "exact" | "similar" };

export function matchPart(index: PartIndex, text: string | undefined | null): PartMatch | null {
  const [whole, ...rest] = partKeys(text);
  if (!whole) return null;
  const hit = index.get(whole);
  if (hit) return { part: hit, how: "exact" };
  const found = [...new Set(rest.map((k) => index.get(k)).filter((p): p is Part => !!p))];
  return found.length === 1 ? { part: found[0], how: "similar" } : null;
}

/** component information fields a part fills in (Inspector, "Match parts", BOM) */
export function partInfo(p: Part): Record<string, string> {
  const out: Record<string, string> = { manufacturer_reference: p.partNumber };
  if (p.manufacturer) out.manufacturer = p.manufacturer;
  if (p.supplier) out.supplier = p.supplier;
  if (p.rating) out.rating = p.rating;
  return out;
}

/* ------------------------------------------------------------------ */
/* Collecting parts from drawings                                       */
/* ------------------------------------------------------------------ */

export type PartUse = { partNumber: string; manufacturer: string; name: string; rating: string; supplier: string; project: string; qty: number };
export type PartGroup = {
  /** suggested record */
  partNumber: string;
  manufacturer: string;
  name: string;
  rating: string;
  supplier: string;
  /** the other ways it is written */
  aliases: string[];
  /** different manufacturers found: someone has to decide */
  manufacturers: string[];
  uses: { project: string; qty: number }[];
  qty: number;
};

const mostCommon = (list: { v: string; n: number }[]): string => {
  const c = new Map<string, number>();
  for (const { v, n } of list) if (v.trim()) c.set(v.trim(), (c.get(v.trim()) ?? 0) + n);
  return [...c].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0] ?? "";
};

/** Uses of parts in drawings, grouped into parts: spellings that share a part number belong together. */
export function groupUses(uses: PartUse[]): PartGroup[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    if (!parent.has(r)) parent.set(r, r);
    return r;
  };
  for (const u of uses) {
    const keys = partKeys(u.partNumber);
    for (const k of keys.slice(1)) parent.set(find(k), find(keys[0]));
  }
  const groups = new Map<string, PartUse[]>();
  for (const u of uses) {
    const k = partKeys(u.partNumber)[0];
    if (!k) continue;
    groups.set(find(k), [...(groups.get(find(k)) ?? []), u]);
  }
  return [...groups.values()]
    .map((list) => {
      const w = (get: (u: PartUse) => string) => list.map((u) => ({ v: get(u), n: 1 }));
      // prefer a spelling that is one number, not two written together
      const single = list.filter((u) => partKeys(u.partNumber).length === 1);
      const partNumber = mostCommon((single.length ? single : list).map((u) => ({ v: u.partNumber, n: 1 })));
      const seen = new Set([partKey(partNumber)]);
      const aliases: string[] = [];
      for (const u of list) {
        const k = partKey(u.partNumber);
        if (!seen.has(k)) (seen.add(k), aliases.push(u.partNumber.trim()));
      }
      const byProject = new Map<string, number>();
      for (const u of list) byProject.set(u.project, (byProject.get(u.project) ?? 0) + u.qty);
      const mf = new Map<string, string>();
      for (const u of list) if (u.manufacturer.trim() && !mf.has(partKey(u.manufacturer))) mf.set(partKey(u.manufacturer), u.manufacturer.trim());
      return {
        partNumber,
        manufacturer: mostCommon(w((u) => u.manufacturer)),
        name: mostCommon(w((u) => u.name)),
        rating: mostCommon(w((u) => u.rating)),
        supplier: mostCommon(w((u) => u.supplier)),
        aliases,
        manufacturers: [...mf.values()],
        uses: [...byProject].map(([project, qty]) => ({ project, qty })).sort((a, b) => b.qty - a.qty),
        qty: list.reduce((n, u) => n + u.qty, 0),
      };
    })
    .sort((a, b) => b.uses.length - a.uses.length || b.qty - a.qty || a.partNumber.localeCompare(b.partNumber));
}
