/**
 * Harness build pack: the wires as they are cut and fitted, not as they are drawn.
 *
 * - One physical wire may be drawn in several parts (off-page arrows, a bend point): the parts are one
 *   wire here, with one number, one length and the two real ends.
 * - A splice (three or more wires on one junction) ends the wires that meet there.
 * - Lengths come from the wire, else from its cable. Missing lengths are counted, never guessed: every
 *   total says how many wires it does not include.
 * - Terminations: what the component says (`termination`), else the parts list, else a crimp contact at a
 *   connector, a ring lug at a bonding stud and a ferrule everywhere else.
 */
import type { Doc, ElemInst, ElementDef, Page, Wire } from "./model";
import { isNotConnectedMark } from "./bom";
import { guessGender, isConnector } from "./mating";
import { isReportDef } from "./reports";
import { cableDesignation, colorLabel, sectionMm2, wireInfo, wiringOf } from "./wiring";
import { matchPart, type PartIndex } from "./parts";
import { buildXlsx, type XlsxSheet } from "./xlsx";

/* ------------------------------------------------------------------ */
/* Lengths                                                              */
/* ------------------------------------------------------------------ */

const UNIT: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, '"': 0.0254, inch: 0.0254, ft: 0.3048, "'": 0.3048 };

/**
 * A length in metres from "1.2 m", "850 mm", "3 ft". A number without a unit is metres for a cable; for a
 * wire, 20 or more is read as millimetres (nobody cuts a 15 mm wire or a 1200 m one in a machine).
 */
export function parseLength(s: string | undefined | null, bare: "cable" | "wire" = "wire"): number | null {
  const m = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*(mm|cm|m|inch|in|ft|"|')?$/i.exec((s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  if (!(n > 0)) return null;
  const u = m[2]?.toLowerCase();
  return Math.round((u ? n * UNIT[u] : bare === "wire" && n >= 20 ? n * 0.001 : n) * 1e6) / 1e6;
}
/** "850 mm", "1.2 m" */
export const formatLength = (m: number): string => (m < 1 ? `${Math.round(m * 1000)} mm` : `${Math.round(m * 1000) / 1000} m`);
/** what to store for an entry: with its unit, or undefined when it is not a length */
export function normLength(s: string, bare: "cable" | "wire" = "wire"): string | undefined {
  const m = parseLength(s, bare);
  return m === null ? undefined : /[a-z"']/i.test(s) ? s.trim().replace(",", ".") : formatLength(m);
}

/* ------------------------------------------------------------------ */
/* Physical wires                                                       */
/* ------------------------------------------------------------------ */

export type HarnessEnd = {
  kind: "pin" | "splice" | "open";
  /** "K1:A1", "splice S3", "open end" */
  address: string;
  ref: string;
  pin: string;
  /** pin name when it says more than the number ("CAN_H") */
  signal: string;
  elId?: string;
  pinId?: string;
  /** what goes on this end */
  termination: string;
  /** other wires on the same terminal point */
  sharedWith: number;
};
export type HarnessWire = {
  /** id of the first drawn part */
  id: string;
  wireIds: string[];
  number: string;
  a: HarnessEnd;
  b: HarnessEnd;
  color: string;
  section: string;
  mm2: number | null;
  cable: string;
  core: string;
  /** metres */
  length: number | null;
  lengthFrom: "wire" | "cable" | null;
  sheets: number[];
};
export type CutLine = { color: string; section: string; count: number; total: number; missing: number; wires: { number: string; from: string; to: string; length: number | null }[] };
export type ConnectorRow = { pin: string; signal: string; side: string; wire: string; color: string; section: string; length: number | null; to: string; cable: string; termination: string };
export type ConnectorTable = { ref: string; name: string; partNumber: string; mate: string; sheets: number[]; rows: ConnectorRow[] };
export type Harness = {
  wires: HarnessWire[];
  /** single wires, by colour and size */
  cut: CutLine[];
  cables: { tag: string; type: string; cores: number; used: number; section: string; length: number | null }[];
  connectors: ConnectorTable[];
  terminations: { what: string; count: number }[];
  /** wires (and cables) without a length */
  missingLength: number;
  missingNumber: number;
  missingSection: number;
};

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const textOf = (d: ElementDef) => [d.name, ...Object.values(d.names ?? {}), d.category].join(" ").toLowerCase();
const STUD = /\bstud\b|chassis|bonding|earth(ing)? (point|bar|stud)|ground (point|bar|stud)|equipotential/;
const isConn = (d: ElementDef) => isConnector(d.linkType === "terminal" ? { ...d, linkType: "simple" } : d);

type Part = { w: Wire; page: Page };

/** The drawn parts of every physical wire. */
export function wireRuns(doc: Doc): Part[][] {
  const pages = doc.pages.filter((p) => !p.archived && p.kind !== "cover" && p.kind !== "contents" && p.kind !== "terminals").sort((a, b) => a.order - b.order);
  const parts: Part[] = pages.flatMap((page) => page.wires.filter((w) => !w.bus).map((w) => ({ w, page })));
  const at = new Map<string, Part[]>();
  const elOf = new Map<string, { e: ElemInst; def?: ElementDef }>();
  for (const p of pages) for (const e of p.elements) elOf.set(e.id, { e, def: doc.defs[e.defId] });
  const put = (k: string, x: Part) => at.set(k, [...(at.get(k) ?? []), x]);
  for (const x of parts) for (const end of [x.w.a, x.w.b]) if (end.k === "pin") put(`e:${end.el}`, x);
    else if (end.k === "junction") put(`j:${end.j}`, x);
  const parent = new Map<Part, Part>(parts.map((x) => [x, x]));
  const find = (x: Part): Part => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const join = (a: Part, b: Part) => void parent.set(find(b), find(a));
  // a junction of exactly two wires is a point on one wire
  for (const [k, list] of at) if ((k.startsWith("j:") || elOf.get(k.slice(2))?.def?.name === "volt_junction") && list.length === 2 && list[0] !== list[1]) join(list[0], list[1]);
  // an arrow and its one counterpart, each with one wire: the wire goes on
  for (const [id, { e, def }] of elOf) {
    if (!isReportDef(def)) continue;
    const links = (e.links ?? []).filter((l) => isReportDef(elOf.get(l)?.def));
    if (links.length !== 1) continue;
    const back = (elOf.get(links[0])!.e.links ?? []).filter((l) => isReportDef(elOf.get(l)?.def));
    const here = at.get(`e:${id}`) ?? [], there = at.get(`e:${links[0]}`) ?? [];
    if (back.length === 1 && here.length === 1 && there.length === 1 && find(here[0]) !== find(there[0])) join(here[0], there[0]);
  }
  const runs = new Map<Part, Part[]>();
  for (const x of parts) runs.set(find(x), [...(runs.get(find(x)) ?? []), x]);
  return [...runs.values()];
}

/** Set (or clear) the length of whole wires, given any drawn part of each: the first part carries it. */
export function setWireLengths(doc: Doc, lengths: Map<string, string | undefined>): number {
  let n = 0;
  for (const run of wireRuns(doc)) {
    const hit = run.find((x) => lengths.has(x.w.id));
    if (!hit) continue;
    const v = lengths.get(hit.w.id);
    for (const x of run) delete x.w.length;
    if (v) run[0].w.length = v;
    n++;
  }
  return n;
}

export function buildHarness(doc: Doc, opts: { parts?: PartIndex } = {}): Harness {
  const std = wiringOf(doc).standard;
  const order = [...doc.pages].filter((p) => !p.archived).sort((a, b) => a.order - b.order);
  const sheetNo = new Map(order.map((p, i) => [p.id, i + 1]));
  const els = new Map<string, { e: ElemInst; def?: ElementDef; page: Page }>();
  for (const p of order) for (const e of p.elements) els.set(e.id, { e, def: doc.defs[e.defId], page: p });
  // the stub to a "Not connected" mark is drawn, not cut
  const stub = (end: Wire["a"]) => end.k === "pin" && !!els.get(end.el) && isNotConnectedMark(els.get(end.el)!.def, els.get(end.el)!.e);
  const runs = wireRuns(doc).filter((run) => !run.some((x) => stub(x.w.a) || stub(x.w.b)));

  // how many physical wires land on each terminal point
  const onPin = new Map<string, number>();
  type RawEnd = { x: Part; end: Wire["a"] };
  const endsOf = (run: Part[]): RawEnd[] => {
    const inside = new Set<string>();
    const seen = new Map<string, number>();
    for (const x of run) for (const end of [x.w.a, x.w.b]) if (end.k === "junction") seen.set(end.j, (seen.get(end.j) ?? 0) + 1);
    for (const [j, n] of seen) if (n > 1) inside.add(j);
    const out: RawEnd[] = [];
    for (const x of run)
      for (const end of [x.w.a, x.w.b]) {
        if (end.k === "junction" && inside.has(end.j)) continue;
        if (end.k === "pin") {
          const t = els.get(end.el);
          if (t?.def?.name === "volt_junction" && run.filter((y) => [y.w.a, y.w.b].some((q) => q.k === "pin" && q.el === end.el)).length > 1) continue;
          // an arrow joined to its counterpart is not an end
          if (isReportDef(t?.def) && run.length > 1 && (t!.e.links ?? []).some((l) => run.some((y) => y !== x && [y.w.a, y.w.b].some((q) => q.k === "pin" && q.el === l)))) continue;
        }
        out.push({ x, end });
      }
    return out;
  };
  const rawEnds = runs.map(endsOf);
  for (const ends of rawEnds) for (const { end } of ends) if (end.k === "pin") onPin.set(`${end.el}/${end.pin}`, (onPin.get(`${end.el}/${end.pin}`) ?? 0) + 1);

  const spliceNo = new Map<string, number>();
  const wires: HarnessWire[] = runs.map((run, ri) => {
    const first = run[0];
    const get = <T,>(f: (x: Part) => T | undefined | "") => run.map(f).find((v) => v !== undefined && v !== "" && v !== null) as T | undefined;
    const info = wireInfo(doc, run.find((x) => x.w.insulation || x.w.section || x.w.cable)?.w ?? first.w);
    const section = (get((x) => wireInfo(doc, x.w).section) ?? "").replace(/\s*mm2$/i, " mm²");
    const color = get((x) => (wireInfo(doc, x.w).colorSource !== "standard" ? wireInfo(doc, x.w).color : undefined)) ?? info.color ?? "";
    const mm2 = sectionMm2(section);
    const cableTag = get((x) => x.w.cable) ?? "";
    const own = get((x) => x.w.length);
    const len = parseLength(own);
    const cable = doc.cables?.find((c) => c.tag === cableTag);
    const cableLen = parseLength(cable?.length, "cable");
    const end = (r: RawEnd | undefined): HarnessEnd => {
      const blank: HarnessEnd = { kind: "open", address: "open end", ref: "", pin: "", signal: "", termination: "", sharedWith: 0 };
      if (!r || r.end.k === "free") return blank;
      if (r.end.k === "junction" || els.get(r.end.el)?.def?.name === "volt_junction") {
        const id = r.end.k === "junction" ? r.end.j : r.end.el;
        if (!spliceNo.has(id)) spliceNo.set(id, spliceNo.size + 1);
        return { ...blank, kind: "splice", address: `splice S${spliceNo.get(id)}`, ref: `S${spliceNo.get(id)}`, termination: "Splice" };
      }
      const t = els.get(r.end.el);
      if (!t?.def) return blank;
      const pinId = r.end.pin;
      const pd = t.def.pins.find((p) => p.id === pinId);
      const ref = t.e.info.label?.trim() || t.def.name;
      if (isReportDef(t.def)) return { ...blank, address: `off-page ${t.e.info.label?.trim() || "arrow"}`, ref };
      const pin = (pd?.number || pd?.name || "").trim();
      const signal = pd?.name && pd.number && pd.name.trim() !== pd.number.trim() ? pd.name.trim() : "";
      return { kind: "pin", address: pin ? `${ref}:${pin}` : ref, ref, pin, signal, elId: t.e.id, pinId, termination: terminationOf(t.e, t.def, section, opts.parts), sharedWith: (onPin.get(`${t.e.id}/${pinId}`) ?? 1) - 1 };
    };
    const ends = rawEnds[ri];
    return {
      id: first.w.id,
      wireIds: run.map((x) => x.w.id),
      number: get((x) => x.w.label?.trim()) ?? "",
      a: end(ends[0]),
      b: end(ends[1]),
      color: color ? colorLabel(color, std) : "",
      section,
      mm2,
      cable: cableTag,
      core: get((x) => x.w.core) ?? "",
      length: len ?? cableLen,
      lengthFrom: len !== null ? "wire" : cableLen !== null ? "cable" : null,
      sheets: [...new Set(run.map((x) => sheetNo.get(x.page.id) ?? 0))].sort((a, b) => a - b),
    };
  });
  wires.sort((x, y) => natural.compare(x.number || "￿", y.number || "￿") || natural.compare(x.a.address, y.a.address));

  // cut list: single wires; the cores of a cable are cut with the cable
  const cut = new Map<string, CutLine>();
  for (const w of wires) {
    if (w.cable) continue;
    const k = `${w.color}|${w.mm2 ?? w.section}`;
    const l = cut.get(k) ?? { color: w.color, section: w.section, count: 0, total: 0, missing: 0, wires: [] };
    l.count++;
    if (w.length === null) l.missing++;
    else l.total += w.length;
    l.wires.push({ number: w.number, from: w.a.address, to: w.b.address, length: w.length });
    cut.set(k, l);
  }
  const cutList = [...cut.values()].sort((a, b) => (sectionMm2(a.section) ?? 1e9) - (sectionMm2(b.section) ?? 1e9) || a.color.localeCompare(b.color));
  for (const l of cutList) {
    l.total = Math.round(l.total * 1000) / 1000;
    l.wires.sort((a, b) => (b.length ?? -1) - (a.length ?? -1) || natural.compare(a.number, b.number));
  }

  const tags = [...new Set([...(doc.cables ?? []).map((c) => c.tag), ...wires.map((w) => w.cable).filter(Boolean)])].sort(natural.compare);
  const cables = tags.map((tag) => {
    const c = doc.cables?.find((x) => x.tag === tag);
    return { tag, type: c ? c.type || cableDesignation(c) : "", cores: c?.cores.length ?? 0, used: wires.filter((w) => w.cable === tag).length, section: c?.section ?? "", length: parseLength(c?.length, "cable") };
  });

  const term = new Map<string, number>();
  for (const w of wires) for (const e of [w.a, w.b]) if (e.termination && e.kind === "pin") term.set(e.termination, (term.get(e.termination) ?? 0) + 1);
  if (spliceNo.size) term.set("Splice", spliceNo.size);

  return {
    wires,
    cut: cutList,
    cables,
    connectors: connectorTables(doc, wires, els, sheetNo),
    terminations: [...term].map(([what, count]) => ({ what, count })).sort((a, b) => a.what.localeCompare(b.what, "en", { numeric: true })),
    missingLength: wires.filter((w) => !w.cable && w.length === null).length + cables.filter((c) => c.length === null).length,
    missingNumber: wires.filter((w) => !w.number).length,
    missingSection: wires.filter((w) => !w.section).length,
  };
}

function terminationOf(e: ElemInst, def: ElementDef, section: string, parts?: PartIndex): string {
  const own = (e.info.termination ?? def.info.termination ?? "").trim();
  const size = section ? ` ${section}` : ", size open";
  if (own) return own;
  const part = parts?.size ? matchPart(parts, e.info.manufacturer_reference ?? def.info.manufacturer_reference) : null;
  if (part?.part.termination) return part.part.termination;
  if (isConn(def)) {
    const g = guessGender(def);
    return `Crimp contact${g ? ` (${g === "male" ? "pin" : "socket"})` : ""}${size}`;
  }
  const mm2 = sectionMm2(section);
  if (STUD.test(textOf(def)) || STUD.test((e.info.description ?? "").toLowerCase())) return `Ring lug${size}`;
  return mm2 !== null && mm2 > 50 ? `Cable lug${size}` : `Ferrule${size}`;
}

function connectorTables(doc: Doc, wires: HarnessWire[], els: Map<string, { e: ElemInst; def?: ElementDef; page: Page }>, sheetNo: Map<string, number>): ConnectorTable[] {
  // connectors by reference; one drawn pole by pole (C3:1, C3:2 …) is one connector C3
  const by = new Map<string, { ids: string[]; poles: boolean }>();
  for (const [id, { e, def }] of els) {
    if (!def || !isConn(def)) continue;
    const ref = e.info.label?.trim();
    if (!ref) continue;
    const m = /^(.+):([^:]+)$/.exec(ref);
    const key = m ? m[1] : ref;
    const c = by.get(key) ?? { ids: [], poles: !!m };
    c.ids.push(id);
    by.set(key, c);
  }
  const at = new Map<string, { w: HarnessWire; far: HarnessEnd; near: HarnessEnd }[]>();
  for (const w of wires)
    for (const [near, far] of [[w.a, w.b], [w.b, w.a]] as const)
      if (near.elId) at.set(`${near.elId}/${near.pinId}`, [...(at.get(`${near.elId}/${near.pinId}`) ?? []), { w, far, near }]);
  const out: ConnectorTable[] = [];
  for (const [ref, c] of by) {
    const rows: ConnectorRow[] = [];
    let name = "", partNumber = "", mate = "";
    const sheets = new Set<number>();
    const strip = doc.terminalStrips?.find((s) => s.tag === ref);
    for (const id of c.ids) {
      const { e, def, page } = els.get(id)!;
      sheets.add(sheetNo.get(page.id) ?? 0);
      name ||= e.info.description?.trim() || (c.poles ? strip?.description ?? "" : def!.names.en ?? def!.name);
      partNumber ||= (e.info.manufacturer_reference ?? def!.info.manufacturer_reference ?? strip?.partNumber ?? "").trim();
      if (e.mate) mate ||= els.get(e.mate.id)?.e.info.label?.trim() ?? "";
      const pole = c.poles ? /:([^:]+)$/.exec(e.info.label!.trim())?.[1] ?? "" : "";
      def!.pins.forEach((p, i) => {
        const pin = c.poles ? pole : (p.number || p.name || String(i + 1)).trim();
        const side = c.poles && def!.pins.length > 1 ? String(i + 1) : "";
        const list = at.get(`${id}/${p.id}`) ?? [];
        const base = { pin, signal: !c.poles && p.name && p.number && p.name !== p.number ? p.name : "", side };
        if (!list.length) rows.push({ ...base, wire: "", color: "", section: "", length: null, to: e.noConnect?.includes(p.id) ? "not connected" : "", cable: "", termination: "" });
        for (const x of list) rows.push({ ...base, wire: x.w.number, color: x.w.color, section: x.w.section, length: x.w.length, to: x.far.address, cable: x.w.cable ? `${x.w.cable}${x.w.core ? `:${x.w.core}` : ""}` : "", termination: x.near.termination });
      });
    }
    if (!rows.some((r) => r.wire || r.to)) continue;
    rows.sort((a, b) => natural.compare(a.pin, b.pin) || a.side.localeCompare(b.side));
    out.push({ ref, name, partNumber, mate, sheets: [...sheets].filter(Boolean).sort((a, b) => a - b), rows });
  }
  return out.sort((a, b) => natural.compare(a.ref, b.ref));
}

/* ------------------------------------------------------------------ */
/* Tables and files                                                     */
/* ------------------------------------------------------------------ */

const len = (m: number | null) => (m === null ? "" : Math.round(m * 1000));
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;

/** "12 of 390 wires and cables have no length — totals do not include them" (empty: complete) */
export function harnessGaps(h: Harness): string[] {
  const all = h.wires.filter((w) => !w.cable).length + h.cables.length;
  return [
    h.missingLength ? `${h.missingLength} of ${all} wires and cables have no length — the totals do not include them` : "",
    h.missingNumber ? `${n(h.missingNumber, "wire")} without a number` : "",
    h.missingSection ? `${n(h.missingSection, "wire")} without a cross-section` : "",
  ].filter(Boolean);
}

export type HarnessTable = { id: "wires" | "cut" | "connectors" | "terminations" | "cables"; title: string; header: string[]; widths: number[]; rows: (string | number)[][] };

/** the pack as tables; `spare` = percentage added to the cut total (waste) */
export function harnessTables(h: Harness, o: { spare?: number } = {}): HarnessTable[] {
  const spare = Math.max(0, o.spare ?? 0);
  const ends = (e: HarnessEnd) => (e.sharedWith ? `${e.termination} (${e.sharedWith + 1} wires here)` : e.termination);
  return [
    {
      id: "wires",
      title: "Wires",
      header: ["Wire", "From", "To", "Colour", "Section", "Length mm", "Cable", "Core", "End 1", "End 2", "Sheets"],
      widths: [12, 22, 22, 9, 11, 10, 9, 7, 30, 30, 9],
      rows: h.wires.map((w) => [w.number, w.a.address, w.b.address, w.color, w.section, len(w.length), w.cable, w.core, ends(w.a), ends(w.b), w.sheets.join(", ")]),
    },
    {
      id: "cut",
      title: "Cut list",
      header: ["Colour", "Section", "Wire", "Length mm", "Pieces", "Total m", ...(spare ? [`With ${spare} % spare m`] : []), "No length"],
      widths: [9, 11, 14, 10, 8, 10, ...(spare ? [16] : []), 10],
      rows: h.cut.flatMap((l) => [
        [l.color, l.section, `${l.color || "any"} ${l.section || "no size"} — total`, "", l.count, l.total, ...(spare ? [Math.round(l.total * (1 + spare / 100) * 100) / 100] : []), l.missing || ""],
        ...l.wires.map((w) => [l.color, l.section, w.number || `${w.from} – ${w.to}`, len(w.length), "", "", ...(spare ? [""] : []), ""] as (string | number)[]),
      ]),
    },
    {
      id: "connectors",
      title: "Connectors",
      header: ["Connector", "Pin", "Side", "Signal", "Wire", "Colour", "Section", "Length mm", "Goes to", "Cable", "Contact"],
      widths: [16, 7, 6, 14, 12, 9, 11, 10, 24, 10, 32],
      rows: h.connectors.flatMap((c) => [
        [c.ref, "", "", [c.name, c.partNumber, c.mate && `mates with ${c.mate}`].filter(Boolean).join(" · "), "", "", "", "", "", "", ""],
        ...c.rows.map((r) => [c.ref, r.pin, r.side, r.signal, r.wire, r.color, r.section, len(r.length), r.to, r.cable, r.termination]),
      ]),
    },
    { id: "terminations", title: "Terminations", header: ["What", "Quantity"], widths: [44, 10], rows: h.terminations.map((t) => [t.what, t.count]) },
    { id: "cables", title: "Cables", header: ["Cable", "Type", "Cores", "Used", "Section", "Length m"], widths: [10, 40, 8, 8, 11, 10], rows: h.cables.map((c) => [c.tag, c.type, c.cores || "", c.used, c.section, c.length ?? ""]) },
  ];
}

export function harnessXlsx(h: Harness, meta: { title: string; subtitle?: string }, o: { spare?: number } = {}): Uint8Array {
  const notes = harnessGaps(h);
  const sheets: XlsxSheet[] = harnessTables(h, o)
    .filter((t) => t.rows.length || t.id === "wires")
    .map((t) => ({ name: t.title, title: [`${t.title} — ${meta.title}`, ...(meta.subtitle ? [meta.subtitle] : []), ...(t.id === "wires" || t.id === "cut" ? notes : [])], header: t.header, rows: t.rows, widths: t.widths }));
  return buildXlsx(sheets);
}
