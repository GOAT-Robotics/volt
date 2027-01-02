/**
 * Load and voltage-drop check of the DC (and single-phase) supplies in a drawing.
 *
 * What it knows: the current each consumer draws (component field "Load current", or the parts list),
 * the ratings of fuses, breakers and converters, wire sizes and lengths. What it does: follows each
 * supply from its + terminal through closed contacts, fuses, terminals and connectors, adds up what
 * hangs behind every fuse and converter, and adds up the drop along the wires there and back.
 *
 * It never guesses a current. Consumers without one are listed, and every sum says "at least" while some
 * are missing; a drop is "at least" while a wire on the way has no length or size. All contacts count as
 * closed (worst case). It is arithmetic on what the drawing says, not a simulation.
 */
import type { Doc, ElemInst, ElementDef, Wire } from "./model";
import { ampacity, indexElements, isTerminal, projectNets, ratedCurrent, sectionFor, type ErcFinding, type ProjectNet } from "./erc";
import { circuits } from "./circuit";
import { terminalGroups } from "./contacts";
import { isConnector, matedPinPairs } from "./mating";
import { isReportDef } from "./reports";
import { matchPart, type PartIndex } from "./parts";
import { parseLength, wireRuns } from "./harness";
import { pinClassOf } from "./pinclass";
import { sectionMm2, wireInfo } from "./wiring";

/** component information field that holds the current a component draws */
export const LOAD_FIELD = "load_current";
/** resistivity of copper at operating temperature (IEC 60364-5-52 annex G), Ω·mm²/m */
export const RHO = 0.0225;

export type LoadSettings = {
  /** largest voltage drop from the supply to a load, % (IEC 60204-1 12.5: 5 %) */
  maxDrop: number;
  /** warn when a fuse or converter carries more than this share of its rating, % */
  headroom: number;
  /** converter efficiency for the current it draws at its input, % */
  efficiency: number;
};
export const DEFAULT_LOADS: LoadSettings = { maxDrop: 5, headroom: 80, efficiency: 90 };
export const loadSettings = (doc: Pick<Doc, "loads">): LoadSettings => ({ ...DEFAULT_LOADS, ...(doc.loads ?? {}) });

/* ------------------------------------------------------------------ */
/* Reading values                                                       */
/* ------------------------------------------------------------------ */

const num = (s: string) => Number(s.replace(",", "."));
const NUM = String.raw`(\d+(?:[.,]\d+)?)`;

/** "3.5 A", "500 mA", "84 W" (needs the voltage). A bare number is ampere. null = not a current. */
export function parseLoad(text: string | undefined | null, volts: number | null): number | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  let m = new RegExp(`^${NUM}\\s*(m)?A?$`, "i").exec(t);
  if (m) return m[2] && !/a$/i.test(t) ? null : num(m[1]) * (m[2] ? 0.001 : 1);
  m = new RegExp(`^${NUM}\\s*(k)?W$`, "i").exec(t);
  if (m) return volts ? (num(m[1]) * (m[2] ? 1000 : 1)) / volts : null;
  return null;
}

/** a current or power written in a rating ("BOXER-6617 24 V 3.5 A", "24 V DC, 2.1 W"), offered as a suggestion only */
export function suggestLoad(rating: string | undefined, volts: number | null): { text: string; amps: number } | null {
  const t = rating ?? "";
  if (/\b(contact|kontakt|switching|CO\b|DC-?13|AC-?15|per (point|contact|channel|output)|fuse|curve)\b/i.test(t) && !/coil/i.test(t)) return null;
  const coil = /coil[^·;|]*/i.exec(t)?.[0];
  const src = coil ?? t;
  const a = new RegExp(`${NUM}\\s*(m)?A\\b(?!h)`, "i").exec(src);
  if (a) return { text: `${a[1]} ${a[2] ? "mA" : "A"}`, amps: num(a[1]) * (a[2] ? 0.001 : 1) };
  const w = new RegExp(`${NUM}\\s*(k)?W\\b(?!h)`, "i").exec(src);
  if (w && volts) return { text: `${w[1]} ${w[2] ? "kW" : "W"}`, amps: (num(w[1]) * (w[2] ? 1000 : 1)) / volts };
  return null;
}

const infoText = (e: ElemInst, def: ElementDef) => [e.info.rating ?? def.info.rating, e.info.description ?? def.info.description, e.info.comment].filter(Boolean).join(" ");
const nameText = (d: ElementDef) => [d.name, ...Object.values(d.names ?? {})].join(" ").toLowerCase();

/** output rating of a converter: "24 V 12.5 A", "OUT 24 V 360 W", "300 W" */
export function converterRating(text: string, volts: number | null): number | null {
  const out = /\bout(?:put)?\b.*$/i.exec(text)?.[0] ?? text;
  const a = [...out.matchAll(new RegExp(`${NUM}\\s*A\\b(?!h)`, "gi"))].pop();
  if (a) return num(a[1]);
  const w = new RegExp(`${NUM}\\s*W\\b`, "i").exec(out);
  return w && volts ? num(w[1]) / volts : null;
}

const BATTERY = /batter(y|ie)|akku|accumulator/;
const CONVERTER = /dc[ /.-]?dc|converter|power supply|psu\b|netzteil|alimentation|buck|boost/;
const PROTECT = /fuse|breaker|mcb|c60|disjoncteur|fusible|sicherung|schutzschalter/;
const DISTRIBUTION = /distribution|\bpdu\b/;
const SWITCHING = /relay|contactor|contact|switch|button|limit|e-?stop|emergency|disconnect|isolator|fuse|breaker/;

/** supply terminals by name; never signals (CAN+, D+, STO1+, BR+, SPK+) */
const PLUS = /^(\+ ?(\d+(\.\d+)? ?V?|V|V ?in|V ?out|in|out|DC|bat|batt)( ?(in|out|dc|s))?|(DC|V|IN|OUT|V ?IN|V ?OUT|B|BAT|BATT|PWR|DCIN|DC ?IN)[ _-]?\+|\d+(\.\d+)? ?V(S|DC|\+)?|VCC|VDD|V ?IN|PWR)$/i;
const MINUS = /^(- ?(\d+(\.\d+)? ?V?|V|V ?in|V ?out|in|out|DC|bat|batt)( ?(in|out|dc|s))?|(DC|V|IN|OUT|V ?IN|V ?OUT|B|BAT|BATT|PWR|DCIN|DC ?IN)[ _-]?-|0 ?V(S|DC| ?in| ?out)?|GND|DGND|PGND|VSS|COM ?0V)$/i;

/* ------------------------------------------------------------------ */
/* The model                                                            */
/* ------------------------------------------------------------------ */

type Dev = { ref: string; ids: string[]; e: ElemInst; def: ElementDef };
export type Consumer = {
  ref: string;
  name: string;
  /** element to select / edit */
  id: string;
  pageId: string;
  /** supply it hangs on (source reference), null when none reaches it */
  source: string | null;
  volts: number | null;
  amps: number | null;
  /** where the current comes from */
  from: "field" | "part" | "converter" | null;
  /** the value typed in the field */
  text: string;
  /** offered from the rating text */
  suggestion: { text: string; amps: number } | null;
};
export type Protection = { ref: string; id: string; kind: "fuse" | "converter"; rated: number | null; amps: number; /** consumers behind it without a current */ unknown: string[]; consumers: string[] };
export type Drop = { ref: string; id: string; source: string; volts: number | null; amps: number; drop: number; percent: number | null; /** wires on the way without a length or size */ missing: number; wires: string[]; /** return path not found: counted as long as the way there */ mirrored: boolean };
export type WireLoad = { id: string; pageId: string; label: string; amps: number; section: string; mm2: number | null };
export type LoadReport = {
  settings: LoadSettings;
  sources: { ref: string; id: string; volts: number | null; kind: "battery" | "converter"; amps: number; unknown: number }[];
  protections: Protection[];
  consumers: Consumer[];
  drops: Drop[];
  wires: WireLoad[];
  /** some consumer has a current: the check says something */
  active: boolean;
  /** why a supply could not be followed ("G2: its terminals have no names …") */
  notes: string[];
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const fmtA = (x: number) => (x < 1 ? `${Math.round(x * 1000)} mA` : `${Math.round(x * 100) / 100} A`);

export function loadReport(doc: Doc, opts: { parts?: PartIndex } = {}): LoadReport {
  const settings = loadSettings(doc);
  const idx = indexElements(doc);
  const { netOfPin } = projectNets(doc, idx);
  const circ = circuits(doc);
  const wires = new Map<string, { w: Wire; pageId: string }>();
  for (const p of doc.pages) if (!p.archived) for (const w of p.wires) wires.set(w.id, { w, pageId: p.id });
  const netAt = (el: string, pin: string) => netOfPin.get(`${el}/${pin}`);

  // one device per reference: a coil here and its contacts there
  const devs = new Map<string, Dev>();
  for (const [id, { e, def, page }] of idx) {
    if (!def || def.name === "volt_junction" || isReportDef(def) || page.kind === "terminals" || page.kind === "cover" || page.kind === "contents") continue;
    const ref = e.info.label?.trim() || `#${id}`;
    const d = devs.get(ref);
    if (!d) devs.set(ref, { ref, ids: [id], e, def });
    else {
      d.ids.push(id);
      // the instance that says most describes the device
      if (!d.e.info[LOAD_FIELD] && (e.info[LOAD_FIELD] || (def.pins.length > d.def.pins.length && !d.e.info.rating))) ((d.e = e), (d.def = def));
    }
  }
  const pinsOf = (d: Dev) => d.ids.flatMap((id) => (idx.get(id)?.def?.pins ?? []).map((p) => ({ id, p, def: idx.get(id)!.def! })));
  // a class set on the pin decides; else its name, read more freely than the wiring checks do ("DC+", "IN+", "+48V IN")
  const isPlus = (x: { p: ElementDef["pins"][number] }) => (x.p.cls ? ["DC+", "L", "L1"].includes(x.p.cls) : ["DC+", "L", "L1"].includes(pinClassOf(x.p) ?? "") || PLUS.test(x.p.name.trim()) || PLUS.test((x.p.number ?? "").trim()));
  const isMinus = (x: { p: ElementDef["pins"][number] }) => (x.p.cls ? ["DC0", "DC-", "N"].includes(x.p.cls) : ["DC0", "DC-", "N"].includes(pinClassOf(x.p) ?? "") || MINUS.test(x.p.name.trim()) || MINUS.test((x.p.number ?? "").trim()));
  const passive = (def: ElementDef) => isTerminal(def) || isConnector(def);
  const netVolts = (n: ProjectNet | undefined): number | null => {
    for (const w of n?.wires ?? []) {
      const v = circ.get(w.id)?.supply?.volts;
      if (v) return Math.abs(v);
    }
    return null;
  };

  /* ---------- devices that pass current on ---------- */
  type Edge = { a: { el: string; pin: string }; b: { el: string; pin: string }; dev: string };
  const edges: Edge[] = [];
  const passes = new Set<string>();
  const notes: string[] = [];
  const kindOf = new Map<string, "battery" | "converter" | "distribution" | "switch" | "other">();
  for (const d of devs.values()) {
    const t = d.ids.map((id) => nameText(idx.get(id)!.def!)).join(" ");
    const about = `${t} ${(d.e.info.description ?? "").toLowerCase()}`;
    const plus = pinsOf(d).filter(isPlus);
    const kind = passive(d.def) ? "other" : BATTERY.test(t) && plus.length ? "battery" : CONVERTER.test(about) && !SWITCHING.test(t) && plus.length >= 2 ? "converter" : DISTRIBUTION.test(about) && plus.length >= 2 ? "distribution" : SWITCHING.test(about) || PROTECT.test(t) || d.def.linkType === "slave" ? "switch" : "other";
    kindOf.set(d.ref, kind);
    if (kind === "other" && !passive(d.def) && d.def.pins.length > 1 && plus.length < (BATTERY.test(t) ? 1 : 2) && (BATTERY.test(t) || CONVERTER.test(t) || DISTRIBUTION.test(t)))
      notes.push(`${d.ref.startsWith("#") ? d.def.name : d.ref}: Volt cannot tell its supply terminals apart — name them (for example IN+, IN-, OUT+, OUT-, +24V, 0V) or set their pin class`);
    if (kind === "distribution") {
      for (const same of [plus, pinsOf(d).filter(isMinus)]) for (let i = 1; i < same.length; i++) edges.push({ a: { el: same[0].id, pin: same[0].p.id }, b: { el: same[i].id, pin: same[i].p.id }, dev: d.ref });
      passes.add(d.ref);
    }
    if (kind !== "switch") continue;
    for (const id of d.ids) {
      const def = idx.get(id)!.def!;
      const groups = terminalGroups(def).filter((g) => g.kind !== "coil" && g.pins.length > 1);
      const pairs = groups.length ? groups.flatMap((g) => g.pins.slice(1).map((p) => [g.pins[0], p])) : def.pins.length === 2 && !plus.length ? [[def.pins[0].id, def.pins[1].id]] : [];
      for (const [a, b] of pairs) (edges.push({ a: { el: id, pin: a }, b: { el: id, pin: b }, dev: d.ref }), passes.add(d.ref));
    }
  }

  // plug-in bridges between neighbouring terminals of a strip
  const byRef = new Map<string, string[]>();
  for (const [id, { e, def }] of idx) if (def && !isReportDef(def) && e.info.label) byRef.set(e.info.label.trim(), [...(byRef.get(e.info.label.trim()) ?? []), id]);
  for (const st of doc.terminalStrips ?? [])
    st.rows.forEach((row, i) => {
      const next = st.rows[i + 1];
      if (!row.bridge || !next) return;
      const a = byRef.get(`${st.tag}${st.sep}${row.num}`)?.[0], b = byRef.get(`${st.tag}${st.sep}${next.num}`)?.[0];
      const pa = a && idx.get(a)!.def!.pins[0], pb = b && idx.get(b)!.def!.pins[0];
      if (a && b && pa && pb) edges.push({ a: { el: a, pin: pa.id }, b: { el: b, pin: pb.id }, dev: `bridge ${st.tag}` });
    });

  /* ---------- what a supply reaches ---------- */
  const adj = new Map<ProjectNet, { to: ProjectNet; dev: string }[]>();
  for (const e of edges) {
    const a = netAt(e.a.el, e.a.pin), b = netAt(e.b.el, e.b.pin);
    if (!a || !b || a === b) continue;
    adj.set(a, [...(adj.get(a) ?? []), { to: b, dev: e.dev }]);
    adj.set(b, [...(adj.get(b) ?? []), { to: a, dev: e.dev }]);
  }
  const reach = (from: ProjectNet[], without?: string) => {
    const seen = new Set(from);
    const q = [...from];
    for (let n = q.pop(); n; n = q.pop()) for (const x of adj.get(n) ?? []) if (x.dev !== without && !seen.has(x.to)) (seen.add(x.to), q.push(x.to));
    return seen;
  };

  type Source = { ref: string; id: string; kind: "battery" | "converter"; out: { el: string; pin: string }[]; ret: { el: string; pin: string }[]; nets: ProjectNet[]; reached: Set<ProjectNet>; volts: number | null; /** one of several outputs with different voltages */ several: boolean; dev: Dev };
  const sources: Source[] = [];
  const addSource = (d: Dev, kind: Source["kind"], out: ReturnType<typeof pinsOf>, ret: ReturnType<typeof pinsOf>) => {
    const nets = [...new Set(out.map((x) => netAt(x.id, x.p.id)).filter((n): n is ProjectNet => !!n))];
    if (!nets.length) return;
    const named = out.map((x) => x.p.volts ?? Number(/(\d+(?:\.\d+)?)\s*V/i.exec(x.p.name)?.[1])).find((v) => v);
    // "IN 30-60 V / OUT 24 V", "48 V / 24 V 12.5 A", "Battery 48 V 60 Ah": a converter's output is the last one written
    const voltsIn = (t: string) => {
      const all = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*V(?![a-z])/gi)].map((m) => num(m[1]));
      const out = /\bout(?:put)?\b[^\d]*(\d+(?:[.,]\d+)?)\s*V/i.exec(t);
      return kind === "converter" ? (out ? num(out[1]) : all[all.length - 1]) : all[0];
    };
    const written = voltsIn(infoText(d.e, d.def)) ?? voltsIn(d.def.name);
    sources.push({ ref: d.ref, id: d.ids[0], kind, out: out.map((x) => ({ el: x.id, pin: x.p.id })), ret: ret.map((x) => ({ el: x.id, pin: x.p.id })), nets, reached: reach(nets), volts: (named ? Math.abs(named) : null) ?? written ?? netVolts(nets[0]), several: false, dev: d });
  };
  for (const d of devs.values()) if (kindOf.get(d.ref) === "battery") addSource(d, "battery", pinsOf(d).filter(isPlus), pinsOf(d).filter(isMinus));
  // converters: the terminals named in / out decide, else the side a supply reaches is the input
  const inputOf = new Map<string, { nets: ProjectNet[]; pins: { el: string; pin: string }[]; ret: { el: string; pin: string }[] }>();
  const conv = [...devs.values()].filter((d) => kindOf.get(d.ref) === "converter");
  for (let round = 0; round < 3; round++)
    for (const d of conv) {
      if (inputOf.has(d.ref) || sources.some((s) => s.ref === d.ref)) continue;
      const plus = pinsOf(d).filter(isPlus), minus = pinsOf(d).filter(isMinus);
      const nm = (x: (typeof plus)[number]) => `${x.p.name} ${x.p.number}`;
      let ins = plus.filter((x) => /in/i.test(nm(x))), outs = plus.filter((x) => /out/i.test(nm(x)));
      if (!ins.length || !outs.length) {
        ins = plus.filter((x) => sources.some((s) => s.ref !== d.ref && s.reached.has(netAt(x.id, x.p.id)!)));
        outs = plus.filter((x) => !ins.includes(x));
        if (!ins.length || !outs.length) {
          if (round < 2) continue;
          // nothing drawn feeds it: with several voltages the highest is what it converts, else every + is an output
          const v = (x: (typeof plus)[number]) => Math.abs(x.p.volts ?? Number(/(\d+(?:\.\d+)?)\s*V/i.exec(nm(x))?.[1] ?? 0));
          const top = Math.max(...plus.map(v));
          ins = plus.some((x) => v(x) && v(x) < top) ? plus.filter((x) => v(x) === top) : [];
          outs = plus.filter((x) => !ins.includes(x));
        }
      }
      const side = (re: RegExp, other: RegExp) => { const l = minus.filter((x) => re.test(nm(x))); return l.length ? l : minus.filter((x) => !other.test(nm(x))); };
      inputOf.set(d.ref, { nets: ins.map((x) => netAt(x.id, x.p.id)).filter((n): n is ProjectNet => !!n), pins: ins.map((x) => ({ el: x.id, pin: x.p.id })), ret: side(/in/i, /out/i).map((x) => ({ el: x.id, pin: x.p.id })) });
      // outputs of different voltages are supplies of their own
      const vOf = (x: (typeof plus)[number]) => Math.abs(x.p.volts ?? Number(/(\d+(?:\.\d+)?)\s*V/i.exec(nm(x))?.[1] ?? 0));
      const levels = [...new Set(outs.map(vOf))];
      const back = side(/out/i, /in/i);
      for (const v of levels) {
        const own = back.filter((x) => vOf(x) === v);
        const n = sources.length;
        addSource(d, "converter", outs.filter((x) => vOf(x) === v), own.length && v ? own : back);
        if (levels.length > 1 && sources.length > n) sources[n].several = true;
      }
    }

  /* ---------- consumers ---------- */
  type Load = Consumer & { nets: ProjectNet[]; pins: { el: string; pin: string }[]; ret: { el: string; pin: string }[]; src: Source | null };
  const loads: Load[] = [];
  for (const d of devs.values()) {
    const kind = kindOf.get(d.ref)!;
    if (kind === "battery" || kind === "distribution" || passive(d.def)) continue;
    const all = pinsOf(d);
    const coil = all.filter((x) => /^A[12]$/i.test(x.p.number || "") || /^A[12]$/i.test(x.p.name || ""));
    const isIn = kind === "converter" ? inputOf.get(d.ref) : null;
    let feed = isIn ? isIn.pins : all.filter(isPlus).map((x) => ({ el: x.id, pin: x.p.id }));
    let ret = isIn ? isIn.ret : all.filter(isMinus).map((x) => ({ el: x.id, pin: x.p.id }));
    if (!feed.length && coil.length) {
      feed = coil.filter((x) => /1$/.test(x.p.number || x.p.name)).map((x) => ({ el: x.id, pin: x.p.id }));
      ret = coil.filter((x) => /2$/.test(x.p.number || x.p.name)).map((x) => ({ el: x.id, pin: x.p.id }));
    }
    const text = (d.e.info[LOAD_FIELD] ?? "").trim();
    // a component that only passes current on is a consumer only when it says so
    if (!feed.length && !text) continue;
    if (kind === "switch" && !coil.length && !text) continue;
    // terminals of a consumer whose names say nothing: whatever a supply reaches
    if (!feed.length) {
      feed = all.filter((x) => sources.some((s) => s.reached.has(netAt(x.id, x.p.id)!))).map((x) => ({ el: x.id, pin: x.p.id }));
      ret = all.filter((x) => circ.get(netAt(x.id, x.p.id)?.wires[0]?.id ?? "")?.isReturn).map((x) => ({ el: x.id, pin: x.p.id }));
    }
    const feeds = feed.map((f) => ({ f, n: netAt(f.el, f.pin) })).filter((x): x is { f: { el: string; pin: string }; n: ProjectNet } => !!x.n);
    // fed by several supplies: the main one is the higher voltage (a drive's 48 V, not its 24 V logic)
    const src = sources.filter((s) => s.ref !== d.ref && feeds.some((x) => s.reached.has(x.n))).sort((a, b) => (b.volts ?? 0) - (a.volts ?? 0))[0] ?? null;
    if (!feeds.length && !text) continue;
    const mine = src ? feeds.filter((x) => src.reached.has(x.n)) : feeds;
    const volts = src?.volts ?? netVolts(mine[0]?.n);
    const own = parseLoad(text, volts);
    const part = opts.parts?.size ? matchPart(opts.parts, d.e.info.manufacturer_reference ?? d.def.info.manufacturer_reference)?.part : undefined;
    const fromPart = own === null ? part?.loadA ?? null : null;
    loads.push({
      ref: d.ref.startsWith("#") ? d.def.name : d.ref,
      name: d.e.info.description?.trim() || d.def.names.en || d.def.name,
      id: d.e.id,
      pageId: idx.get(d.e.id)!.page.id,
      source: src?.ref ?? null,
      volts,
      amps: own !== null ? r3(own) : fromPart,
      from: own !== null ? "field" : fromPart !== null ? "part" : null,
      text,
      suggestion: own === null && fromPart === null && kind !== "converter" && (kind !== "switch" || /coil/i.test(d.e.info.rating ?? d.def.info.rating ?? "")) ? suggestLoad(d.e.info.rating ?? d.def.info.rating, volts) : null,
      nets: mine.map((x) => x.n),
      pins: mine.map((x) => x.f),
      ret,
      src,
    });
  }
  // a converter draws what its own consumers need; the innermost supply first
  const outSum = (s: Source) => loads.filter((l) => l.src === s).reduce((a, l) => ({ amps: a.amps + (l.amps ?? 0), unknown: a.unknown + (l.amps === null ? 1 : 0) }), { amps: 0, unknown: 0 });
  for (let round = 0; round < 4; round++)
    for (const s of sources) {
      if (s.kind !== "converter") continue;
      const l = loads.find((x) => x.id === s.dev.e.id);
      if (!l || (l.from !== null && l.from !== "converter")) continue;
      const watts = sources.filter((x) => x.dev === s.dev).reduce((n, x) => n + outSum(x).amps * (x.volts ?? 0), 0);
      if (!watts || !l.volts) continue;
      ((l.amps = r3(watts / (l.volts * (settings.efficiency / 100)))), (l.from = "converter"));
    }

  // a converter's input is only as well known as what hangs on its outputs
  const unknownOf = (ls: Load[]): string[] => [...new Set(ls.flatMap((l) => (l.amps === null ? [l.ref] : l.from === "converter" ? loads.filter((x) => x.src?.dev.e.id === l.id && x.amps === null).map((x) => x.ref) : [])))];

  /* ---------- fuses, breakers, converters ---------- */
  const protections: Protection[] = [];
  for (const d of devs.values()) {
    if (kindOf.get(d.ref) !== "switch" || !PROTECT.test(nameText(d.def)) || !passes.has(d.ref)) continue;
    const behind = new Set<Load>();
    for (const s of sources) {
      const left = reach(s.nets, d.ref);
      for (const l of loads) if (l.src === s && l.nets.length && !l.nets.some((n) => left.has(n))) behind.add(l);
    }
    if (!behind.size) continue;
    protections.push({ ref: d.ref, id: d.ids[0], kind: "fuse", rated: ratedCurrent(d.e), amps: r3([...behind].reduce((n, l) => n + (l.amps ?? 0), 0)), unknown: unknownOf([...behind]), consumers: [...behind].map((l) => l.ref) });
  }
  for (const s of sources) {
    if (s.kind !== "converter") continue;
    const mine = loads.filter((l) => l.src === s);
    if (!mine.length) continue;
    const set = parseLoad(s.dev.e.info.output_current, null);
    protections.push({ ref: s.ref, id: s.id, kind: "converter", rated: set ?? (s.several ? null : converterRating(infoText(s.dev.e, s.dev.def), s.volts)), amps: r3(outSum(s).amps), unknown: unknownOf(mine), consumers: mine.map((l) => l.ref) });
  }

  /* ---------- currents in the wires, voltage drop ---------- */
  type Hop = { to: string; r: number; wire?: string; missing: boolean };
  const g = new Map<string, Hop[]>();
  const link = (a: string, b: string, r: number, wire?: string, missing = false) => {
    g.set(a, [...(g.get(a) ?? []), { to: b, r, wire, missing }]);
    g.set(b, [...(g.get(b) ?? []), { to: a, r, wire, missing }]);
  };
  const P = (el: string, pin: string) => `p:${el}/${pin}`;
  // the length of a wire drawn in parts sits on one of them: it counts once, and none of the parts is "missing"
  const known = new Set<string>();
  const carried = new Map<string, number>();
  for (const run of wireRuns(doc)) {
    const cable = run.map((x) => doc.cables?.find((c) => c.tag === x.w.cable)?.length).find(Boolean);
    const m = run.map((x) => parseLength(x.w.length)).find((v) => v !== null) ?? parseLength(cable, "cable");
    if (m === null || m === undefined) continue;
    for (const x of run) known.add(x.w.id);
    carried.set(run[0].w.id, m);
  }
  for (const [id, { w }] of wires) {
    const ends = [w.a, w.b].map((e) => (e.k === "pin" ? P(e.el, e.pin) : e.k === "junction" ? `j:${e.j}` : null));
    if (!ends[0] || !ends[1]) continue;
    const mm2 = sectionMm2(wireInfo(doc, w).section);
    const len = carried.get(id) ?? 0;
    link(ends[0], ends[1], mm2 ? (RHO * len) / mm2 : 0, id, !known.has(id) || !mm2);
  }
  for (const [, { e, def }] of idx) {
    if (!def) continue;
    if (e.mate?.gender === "male") {
      const o = idx.get(e.mate.id);
      if (o?.def) for (const p of matedPinPairs(def, o.def)) link(P(e.id, p.a), P(o.e.id, p.b), 0);
    }
    if (isReportDef(def)) for (const l of e.links ?? []) { const o = idx.get(l); if (o?.def && e.id < l) for (const a of def.pins) for (const b of o.def.pins) link(P(e.id, a.id), P(l, b.id), 0); }
    // feed-through terminals, splices: pins that are one conductor
    for (let i = 1; i < def.pins.length; i++) {
      const a = netAt(e.id, def.pins[0].id), b = netAt(e.id, def.pins[i].id);
      if (a && a === b && (isTerminal(def) || def.name === "volt_junction" || /splice|bridge|jumper/.test(nameText(def)))) link(P(e.id, def.pins[0].id), P(e.id, def.pins[i].id), 0);
    }
  }
  for (const e of edges) link(P(e.a.el, e.a.pin), P(e.b.el, e.b.pin), 0);
  const tree = (from: { el: string; pin: string }[]) => {
    // shortest way by resistance, then by number of hops
    const best = new Map<string, { cost: number; prev: string | null; hop: Hop | null }>();
    const open: { k: string; cost: number }[] = [];
    for (const f of from) (best.set(P(f.el, f.pin), { cost: 0, prev: null, hop: null }), open.push({ k: P(f.el, f.pin), cost: 0 }));
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i].cost < open[bi].cost) bi = i;
      const cur = open.splice(bi, 1)[0];
      if (cur.cost > best.get(cur.k)!.cost) continue;
      for (const h of g.get(cur.k) ?? []) {
        const c = cur.cost + h.r + 1e-7;
        const b = best.get(h.to);
        if (b && b.cost <= c) continue;
        best.set(h.to, { cost: c, prev: cur.k, hop: h });
        open.push({ k: h.to, cost: c });
      }
    }
    return best;
  };
  const amps = new Map<string, number>();
  const rOf = new Map<string, number>();
  type Way = { hops: Hop[] } | null;
  const ways: { l: Load; go: Way; back: Way }[] = [];
  for (const s of sources) {
    const mine = loads.filter((l) => l.src === s && l.amps);
    if (!mine.length) continue;
    const out = tree(s.out), ret = s.ret.length ? tree(s.ret) : new Map();
    const walk = (t: ReturnType<typeof tree>, ends: { el: string; pin: string }[]): Way => {
      const end = ends.map((e) => P(e.el, e.pin)).filter((k) => t.has(k)).sort((a, b) => t.get(a)!.cost - t.get(b)!.cost)[0];
      if (!end) return null;
      const hops: Hop[] = [];
      for (let k: string | null = end; k; k = t.get(k)!.prev) { const h = t.get(k)!.hop; if (h) hops.push(h); }
      return { hops };
    };
    for (const l of mine) {
      const go = walk(out, l.pins), back = walk(ret, l.ret);
      for (const w of [go, back]) for (const h of w?.hops ?? []) if (h.wire) (amps.set(h.wire, (amps.get(h.wire) ?? 0) + l.amps!), rOf.set(h.wire, h.r));
      ways.push({ l, go, back });
    }
  }
  const drops: Drop[] = [];
  for (const { l, go, back } of ways) {
    if (!go) continue;
    const side = (w: Way) => (w?.hops ?? []).reduce((n, h) => n + (h.wire ? (amps.get(h.wire) ?? 0) * h.r : 0), 0);
    const miss = (w: Way) => (w?.hops ?? []).filter((h) => h.wire && h.missing).length;
    const drop = side(go) + (back ? side(back) : side(go));
    const ids = [...new Set([...go.hops, ...(back?.hops ?? [])].map((h) => h.wire).filter((x): x is string => !!x))];
    drops.push({ ref: l.ref, id: l.id, source: l.src!.ref, volts: l.volts, amps: l.amps!, drop: r3(drop), percent: l.volts ? Math.round((drop / l.volts) * 1000) / 10 : null, missing: miss(go) + miss(back), wires: ids, mirrored: !back });
  }
  drops.sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0) || b.drop - a.drop);
  const wireLoads: WireLoad[] = [...amps].map(([id, a]) => {
    const { w, pageId } = wires.get(id)!;
    const section = wireInfo(doc, w).section ?? "";
    return { id, pageId, label: w.label ?? "", amps: r3(a), section, mm2: sectionMm2(section) };
  });
  const order = (l: Load) => (l.amps === null ? 1 : 0);
  return {
    settings,
    sources: sources.map((s) => ({ ref: s.ref, id: s.id, volts: s.volts, kind: s.kind, ...(({ amps, unknown }) => ({ amps: r3(amps), unknown }))(outSum(s)) })),
    protections: protections.sort((a, b) => (b.rated ? b.amps / b.rated : 0) - (a.rated ? a.amps / a.rated : 0)),
    consumers: loads
      .map(({ nets: _n, pins: _p, ret: _r, src: _s, ...c }) => c)
      .sort((a, b) => order(a as Load) - order(b as Load) || a.ref.localeCompare(b.ref, "en", { numeric: true })),
    drops,
    wires: wireLoads.sort((a, b) => b.amps - a.amps),
    notes,
    active: loads.some((l) => l.amps !== null && l.from !== "converter"),
  };
}

/* ------------------------------------------------------------------ */
/* Findings                                                             */
/* ------------------------------------------------------------------ */

const list = (x: string[]) => (x.length > 6 ? `${x.slice(0, 6).join(", ")} and ${x.length - 6} more` : x.join(", "));

/** findings for the checks; nothing until the drawing says what at least one consumer draws */
export function checkLoads(doc: Doc, opts: { parts?: PartIndex } = {}): ErcFinding[] {
  const r = loadReport(doc, opts);
  if (!r.active) return [];
  const out: ErcFinding[] = [];
  const idx = indexElements(doc);
  const at = (id: string): Pick<ErcFinding, "pageId" | "anchor"> => {
    const x = idx.get(id);
    return x ? { pageId: x.page.id, anchor: { type: "element", id, x: x.e.x, y: x.e.y } } : {};
  };
  const least = (unknown: string[]) => (unknown.length ? ` (at least: ${list(unknown)} ${unknown.length === 1 ? "has" : "have"} no load current)` : "");
  for (const p of r.protections) {
    if (!p.rated) continue;
    const what = p.kind === "converter" ? "supplies" : "carries";
    if (p.amps > p.rated + 1e-9)
      out.push({ level: "error", code: `load.${p.kind}`, category: "load", message: `${p.ref} (${p.rated} A) ${what} ${fmtA(p.amps)}${least(p.unknown)}`, suggestion: p.kind === "converter" ? "Use a larger converter, or move consumers to another supply." : `Split the circuit, or use a larger rating with conductors to match (${sectionFor(p.amps) ? `at least ${sectionFor(p.amps)} mm²` : "larger conductors"}). Consumers: ${list(p.consumers)}.`, ids: [p.id], fact: `over|${p.rated}`, ...at(p.id) });
    else if (p.amps > (p.rated * r.settings.headroom) / 100 + 1e-9)
      out.push({ level: "warning", code: `load.${p.kind}Headroom`, category: "load", message: `${p.ref} (${p.rated} A) ${what} ${fmtA(p.amps)}, more than ${r.settings.headroom} % of its rating${least(p.unknown)}`, suggestion: "Continuous load close to the rating trips early when warm. Leave more reserve, or confirm that these consumers never run together.", ids: [p.id], fact: `near|${p.rated}`, ...at(p.id) });
  }
  // one finding per conductor and size: its drawn parts carry the same current
  const { netOfWire } = projectNets(doc, idx);
  const weak = new Map<string, WireLoad[]>();
  for (const w of r.wires) {
    if (w.mm2 === null || w.amps <= ampacity(w.mm2) + 1e-9) continue;
    const k = `${netOfWire.get(w.id)?.id ?? w.id}|${w.mm2}`;
    weak.set(k, [...(weak.get(k) ?? []), w]);
  }
  for (const ws of weak.values()) {
    const w = ws[0], mm2 = w.mm2!;
    const a = doc.pages.find((p) => p.id === w.pageId)?.wires.find((q) => q.id === w.id)?.pts[0];
    const names = [...new Set(ws.map((x) => x.label).filter(Boolean))];
    out.push({ level: "error", code: "load.wire", category: "load", message: `Wire ${names.length ? list(names) : "without number"} carries ${fmtA(w.amps)}; ${mm2} mm² carries about ${ampacity(mm2)} A (IEC 60204-1 Table 6, method B2)`, suggestion: `Use ${sectionFor(w.amps) ? `at least ${sectionFor(w.amps)} mm²` : "a larger size"}. Wiring in free air carries more: accept the finding with the installation method if that applies.`, ids: ws.map((x) => x.id).slice(0, 20), fact: `${mm2}|${Math.round(w.amps)}`, pageId: w.pageId, ...(a ? { anchor: { type: "wire" as const, id: w.id, x: a.x, y: a.y } } : {}) });
  }
  for (const d of r.drops)
    if (d.percent !== null && d.percent > r.settings.maxDrop)
      out.push({ level: "warning", code: "load.drop", category: "load", message: `Voltage drop from ${d.source} to ${d.ref} is ${d.missing ? "at least " : ""}${d.drop} V (${d.percent} % of ${d.volts} V, limit ${r.settings.maxDrop} %)`, suggestion: "Use a larger cross-section or a shorter run (IEC 60204-1 12.5: 5 % between supply and load).", ids: [d.id], fact: `${Math.round(d.percent)}%`, ...at(d.id) });
  return out;
}

/** the report as tables (assistants, CSV) */
export function loadTables(r: LoadReport): { title: string; header: string[]; rows: (string | number)[][] }[] {
  const a = (x: number | null) => (x === null ? "not known" : fmtA(x));
  return [
    { title: "Fuses, breakers and converters", header: ["Device", "Rating", "Carries", "Load %", "Consumers without a current", "Consumers"], rows: r.protections.map((p) => [p.ref, p.rated === null ? "not known" : `${p.rated} A`, `${p.unknown.length ? "at least " : ""}${fmtA(p.amps)}`, p.rated ? Math.round((p.amps / p.rated) * 100) : "", p.unknown.join(", "), p.consumers.join(", ")]) },
    { title: "Consumers", header: ["Component", "Name", "Supply", "Volts", "Current", "From", "Rating suggests"], rows: r.consumers.map((c) => [c.ref, c.name, c.source ?? "not reached", c.volts ?? "", a(c.amps), c.from === "field" ? "component" : c.from === "part" ? "parts list" : c.from === "converter" ? "its consumers" : "", c.suggestion?.text ?? ""]) },
    { title: "Voltage drop", header: ["Component", "Supply", "Current", "Drop V", "Drop %", "Wires without length or size"], rows: r.drops.map((d) => [d.ref, d.source, fmtA(d.amps), d.drop, d.percent ?? "", d.missing || ""]) },
  ];
}
