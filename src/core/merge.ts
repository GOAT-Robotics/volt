/**
 * Bringing changes from one version line into another: main line → customer variant (or back).
 *
 * A three-way comparison: what `theirs` (the version the changes come from) changed since the common
 * ancestor, set against what `ours` (the working draft) did to the same things. Components, wires and
 * texts keep their id when a version is copied, so the same thing is found again even after renaming or
 * moving; a component that was redrawn is found by its reference, and then only its data is taken.
 *
 *   clean      only theirs changed it → can be taken as is
 *   conflict   a person decides: both changed the same property (taking it means theirs), the reference is
 *              used for something else here, or it would land on a sheet that was redrawn here
 *   data       redrawn here under the same reference → its data (part number, rating …) can be taken
 *   missing    it is not in ours (deleted, or its sheet is) → nothing to change here
 *   skipped    left out on purpose in an earlier merge and unchanged since
 *
 * Position and looks never conflict: when both moved something, ours stays where it is.
 * `bases` are versions both lines have in common, oldest first: the branch point and the versions merged
 * before; ours is measured against the closest one, so an earlier merge does not come back as a conflict.
 */
import type { Doc, ElemInst, ElementDef, Junction, Page, Wire, WireEnd } from "./model";
import { ensureInstanceTexts, refreshAttached } from "./ops";
import { duplicateRefs } from "./numbering";
import { endPoint } from "./topology";
import { orthoRoute } from "./wires";
import { stableStringify } from "./stable-json";

export type MergeArea = "symbol" | "page" | "element" | "wire" | "text" | "shape" | "cable" | "strip" | "project";
export type MergeState = "clean" | "conflict" | "data" | "missing" | "skipped";
export type MergeChange = {
  key: string;
  area: MergeArea;
  kind: "added" | "removed" | "changed";
  state: MergeState;
  /** only position, routing or looks */
  layout: boolean;
  /** sheet in theirs (for grouping) */
  pageId: string | null;
  page: string;
  id: string;
  label: string;
  details: string[];
  /** why it is a conflict / missing, what is taken */
  note?: string;
  /** other changes it cannot do without */
  needs: string[];
  /** remembers this very change when it is left out */
  mark: string;
  /** properties to take */
  units: string[];
  /** id in ours when it was found by reference */
  target?: string;
};
export type MergePlan = { changes: MergeChange[]; /** already the same in ours */ applied: number };
export type MergeResult = { applied: number; touched: { pageId: string; ids: string[] }[]; notes: string[] };

const S = stableStringify;
const same = (a: unknown, b: unknown) => S(a ?? null) === S(b ?? null);
const copy = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** short hash of a value (to recognise a change that was skipped) */
function hash(v: unknown): string {
  const s = S(v ?? null);
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = (Math.imul(b, 33) ^ s.charCodeAt(i)) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

/* ------------------------------------------------------------------ */
/* Properties that change together ("units")                            */
/* ------------------------------------------------------------------ */

type Units = Record<string, unknown>;
const LAYOUT = new Set(["position", "path", "texts", "look", "labelPos"]);
const ELEMENT_LOOK = ["outlineOverride", "frame", "showInfo", "infoLayout", "showPinNumbers", "showPinNames", "xrefPos", "z", "hidden"] as const;
const WIRE_DATA = { number: ["label", "labelLocked"], cable: ["cable", "core"], circuit: ["pot", "use", "fn", "vclass"], colour: ["insulation"], section: ["section"], length: ["length"], "end names": ["endLabels"], bus: ["bus"] } as const;

/** texts without ids and without the ones the editor adds by itself */
function textsOf(doc: Doc, e: ElemInst): unknown {
  const def = doc.defs[e.defId];
  const c = { ...e, texts: copy(e.texts ?? []) };
  if (def && !def.placeholder) ensureInstanceTexts(def, c);
  return c.texts
    .map(({ id: _i, uuid: _u, ...t }) => t)
    .filter((t) => !(t.x === null && t.y === null && !t.override && !t.rotation && !t.text))
    .map((t) => S(t))
    .sort();
}

/** ids of a document's components (links to things that no longer exist say nothing) */
const known = new WeakMap<Page[], Set<string>>();
function idsIn(doc: Doc): Set<string> {
  let s = known.get(doc.pages);
  if (!s) known.set(doc.pages, (s = new Set(doc.pages.flatMap((p) => p.elements.map((e) => e.id)))));
  return s;
}

function elementUnits(doc: Doc, e: ElemInst): Units {
  const u: Units = { symbol: e.defId, position: [e.x, e.y, e.rot, !!e.mirror, e.scale ?? 1], texts: textsOf(doc, e), look: ELEMENT_LOOK.map((k) => e[k] ?? null), links: (e.links ?? []).filter((l) => idsIn(doc).has(l)).sort(), mate: e.mate ? [e.mate.id, e.mate.gender] : null, "no connect": [...(e.noConnect ?? [])].sort() };
  for (const [k, v] of Object.entries(e.info)) if (v !== "" && v !== undefined) u[`info.${k}`] = v;
  return u;
}
const endId = (e: WireEnd) => (e.k === "pin" ? `${e.el}/${e.pin}` : e.k === "junction" ? `j:${e.j}` : "free");
function wireUnits(w: Wire): Units {
  const u: Units = { ends: [endId(w.a), endId(w.b)], path: w.pts.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]), look: w.override ?? null, labelPos: w.labelPos ?? null };
  for (const [k, fields] of Object.entries(WIRE_DATA)) u[k] = fields.map((f) => (w as Record<string, unknown>)[f] ?? null);
  return u;
}
function pageUnits(p: Page): Units {
  const u: Units = { title: p.title, border: p.border, "title block": [p.titleBlock.show, p.titleBlock.template], cover: p.cover ?? null };
  for (const [k, v] of Object.entries(p.titleBlock.fields)) if (v) u[`field.${k}`] = v;
  return u;
}

const UNIT_NAMES: Record<string, string> = { "info.label": "reference", "info.manufacturer_reference": "part number", "info.description": "name", "info.manufacturer": "manufacturer", "info.rating": "rating", "info.supplier": "supplier", ends: "connection", path: "routing", texts: "labels", look: "appearance", labelPos: "number position", mate: "mating", links: "links" };
const nameOf = (u: string) => UNIT_NAMES[u] ?? u.replace(/^(info|field)\./, "").replace(/_/g, " ");
const show = (v: unknown): string => {
  if (v === undefined || v === null || v === "") return "none";
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== false && x !== "").map(show).join(" ") || "none";
  return typeof v === "object" ? "…" : String(v).slice(0, 60);
};
const QUIET = new Set(["position", "path", "texts", "look", "labelPos", "border", "cover", "symbol", "ends", "links", "mate"]);
const detail = (u: string, from: unknown, to: unknown) => (QUIET.has(u) ? nameOf(u) : `${nameOf(u)}: ${show(from)} → ${show(to)}`);

const changedUnits = (a: Units, b: Units) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));

/* ------------------------------------------------------------------ */
/* Plan                                                                 */
/* ------------------------------------------------------------------ */

type Found<T> = { x: T; page: Page };
type Index = { pages: Map<string, Page>; el: Map<string, Found<ElemInst>>; wire: Map<string, Found<Wire>>; text: Map<string, Found<Page["texts"][number]>>; shape: Map<string, Found<Page["shapes"][number]>>; junction: Map<string, Found<Junction>> };
function indexOf(doc: Doc): Index {
  const ix: Index = { pages: new Map(), el: new Map(), wire: new Map(), text: new Map(), shape: new Map(), junction: new Map() };
  for (const page of doc.pages) {
    ix.pages.set(page.id, page);
    for (const x of page.elements) ix.el.set(x.id, { x, page });
    for (const x of page.wires) ix.wire.set(x.id, { x, page });
    for (const x of page.texts) ix.text.set(x.id, { x, page });
    for (const x of page.shapes) ix.shape.set(x.id, { x, page });
    for (const x of page.junctions) ix.junction.set(x.id, { x, page });
  }
  return ix;
}

const refOf = (doc: Doc, e: ElemInst) => e.info.label?.trim() || doc.defs[e.defId]?.name || "component";
const wireName = (w: Wire) => (w.label ? `wire ${w.label}` : "wire without number");
const elKey = (id: string) => `element:${id}`, wireKey = (id: string) => `wire:${id}`;

export function planMerge(bases: Doc[], theirs: Doc, ours: Doc, opts: { skipped?: string[] } = {}): MergePlan {
  if (!bases.length) throw new Error("A merge needs the version both lines started from");
  const skipped = new Set(opts.skipped ?? []);
  const B = bases.map(indexOf), T = indexOf(theirs), O = indexOf(ours);
  const changes: MergeChange[] = [];
  let applied = 0;
  const sheet = (p: Page) => p.title;
  // references that are unique in ours, for components that were redrawn
  const byRef = new Map<string, ElemInst[]>();
  for (const { x, page } of O.el.values()) if (!page.archived && x.info.label?.trim()) byRef.set(x.info.label.trim(), [...(byRef.get(x.info.label.trim()) ?? []), x]);
  const redrawn = (e: ElemInst): ElemInst | null => {
    const ref = e.info.label?.trim();
    const l = ref ? byRef.get(ref) ?? [] : [];
    // the same reference must be new here: one that exists in theirs under its own id is that component
    return l.length === 1 && !T.el.has(l[0].id) ? l[0] : null;
  };

  // sheets the two lines had in common that were largely redrawn here: what is added there may land on top of things
  const redrawnSheet = new Map<string, string>();
  for (const [id, o] of O.pages) {
    const was = [...new Set(B.flatMap((b) => (b.pages.get(id) ? [...b.pages.get(id)!.elements, ...b.pages.get(id)!.wires].map((x) => x.id) : [])))];
    const here = new Set([...o.elements, ...o.wires].map((x) => x.id));
    const kept = was.filter((x) => here.has(x)).length;
    if (was.length >= 6 && kept < was.length / 2) redrawnSheet.set(id, `This sheet was redrawn here (${kept} of ${was.length} of its parts are left) — check where it lands`);
  }

  const push = (c: Omit<MergeChange, "mark" | "needs"> & { needs?: string[] }, value: unknown) => {
    const mark = `${c.key}@${hash(value)}`;
    const x: MergeChange = { ...c, needs: c.needs ?? [], mark };
    if (skipped.has(mark) && (x.state === "clean" || x.state === "conflict" || x.state === "data")) ((x.note = [x.state === "conflict" ? x.note : "", "Left out in an earlier merge"].filter(Boolean).join(" · ")), (x.state = "skipped"));
    changes.push(x);
  };

  /** the shared version of a thing that ours is closest to, and the newest one theirs can be measured from */
  function compare(units: (doc: Doc, x: never) => Units, docs: { doc: Doc; x: unknown }[], t: Units, o: Units | null) {
    const bu = docs.map((d) => units(d.doc, d.x as never));
    if (!o) return { b: bu[bu.length - 1] };
    let best = 0;
    bu.forEach((u, i) => {
      if (changedUnits(u, o).length <= changedUnits(bu[best], o).length) best = i;
    });
    return { b: bu[best] };
  }

  function item<X extends { id: string }>(area: MergeArea, key: string, get: (i: Index) => Found<X> | undefined, units: (doc: Doc, x: X) => Units, label: (doc: Doc, x: X) => string, extra: { needs?: (x: X, changed: string[]) => string[]; addable?: (x: X) => string | null; /** why adding it needs a decision */ doubt?: (x: X) => string | null } = {}) {
    const t = get(T), o = get(O);
    // left out before and the same since: measured from where the lines parted, so that it stays on offer
    const again = skipped.size > 0 && skipped.has(`${key}@${hash(t ? units(theirs, t.x) : "removed")}`);
    const bs = (again ? B.slice(0, 1) : B).map((ix, i) => ({ doc: bases[i], f: get(ix) })).filter((q): q is { doc: Doc; f: Found<X> } => !!q.f).map((q) => ({ doc: q.doc, x: q.f.x, page: q.f.page }));
    if (!t && !bs.length) return;
    const page = t?.page ?? bs[bs.length - 1].page;
    const base = { key, area, pageId: page.id, page: sheet(page), id: (t?.x ?? bs[0].x).id };
    // added in theirs
    if (t && !bs.length) {
      if (o) {
        // came in by an earlier merge or was copied over: compare as changed against itself
        applied++;
        return;
      }
      const why = extra.addable?.(t.x) ?? (O.pages.has(page.id) ? null : `Its sheet “${sheet(page)}” is not in this version`);
      const doubt = why ? null : [extra.doubt?.(t.x), redrawnSheet.get(page.id)].filter(Boolean).join(" · ") || null;
      push({ ...base, kind: "added", state: why ? "missing" : doubt ? "conflict" : "clean", layout: area === "text" || area === "shape", label: label(theirs, t.x), details: [], note: why ?? doubt ?? undefined, needs: why ? [] : extra.needs?.(t.x, ["*"]), units: ["*"] }, units(theirs, t.x));
      return;
    }
    // removed in theirs
    if (!t) {
      if (!o) return void applied++;
      const ou = units(ours, o.x);
      const { b } = compare(units as never, bs, {}, ou);
      const mine = changedUnits(b, ou).filter((u) => !LAYOUT.has(u));
      push({ ...base, kind: "removed", state: mine.length ? "conflict" : "clean", layout: area === "text" || area === "shape", label: label(ours, o.x), details: [], note: mine.length ? `Changed here: ${mine.map(nameOf).join(", ")}` : undefined, units: ["*"] }, "removed");
      return;
    }
    // changed in theirs
    const tu = units(theirs, t.x);
    if (!o) {
      const last = units(bs[bs.length - 1].doc, bs[bs.length - 1].x);
      const first = units(bs[0].doc, bs[0].x);
      const ch = changedUnits(first, tu).filter((u) => !LAYOUT.has(u));
      if (!ch.length) return;
      const twin = area === "element" ? redrawn(t.x as unknown as ElemInst) : null;
      if (twin) {
        const own = twin.info;
        const data = ch.filter((u) => u.startsWith("info.") && u !== "info.label" && !same((t.x as unknown as ElemInst).info[u.slice(5)], own[u.slice(5)]));
        if (data.length) {
          const clash = data.filter((u) => own[u.slice(5)] && !same(own[u.slice(5)], first[u]));
          // the same reference on another kind of symbol may be another component altogether (B1: a lidar there, the battery here)
          const here = ours.defs[twin.defId]?.name ?? "", there = theirs.defs[(t.x as unknown as ElemInst).defId]?.name ?? "";
          if (here !== there) {
            push({ ...base, kind: "changed", state: "conflict", layout: false, label: label(theirs, t.x), details: data.map((u) => detail(u, own[u.slice(5)], tu[u])), note: `${refOf(ours, twin)} here is “${here}”, there “${there}” — take the data only if it is the same component`, units: data, target: twin.id }, tu);
            return;
          }
          push({ ...base, kind: "changed", state: clash.length ? "conflict" : "data", layout: false, label: label(theirs, t.x), details: data.map((u) => detail(u, own[u.slice(5)], tu[u])), note: `Redrawn here as another ${refOf(ours, twin)}: only its data is taken${clash.length ? ` · different here: ${clash.map(nameOf).join(", ")}` : ""}`, units: data, target: twin.id }, tu);
        } else applied++;
        return;
      }
      if (!changedUnits(last, tu).length && bs.length > 1) return;
      push({ ...base, kind: "changed", state: "missing", layout: false, label: label(theirs, t.x), details: ch.map((u) => detail(u, first[u], tu[u])), note: O.pages.has(page.id) ? "Deleted in this version" : `Its sheet “${sheet(page)}” is not in this version`, units: [] }, tu);
      return;
    }
    const ou = units(ours, o.x);
    const { b } = compare(units as never, bs, tu, ou);
    const ch = changedUnits(b, tu);
    if (!ch.length) return;
    // the routing belongs to the connection: a wire that goes elsewhere takes its new path
    const open = ch.filter((u) => !same(ou[u], tu[u]));
    if (!open.length) return void applied++;
    const clash = open.filter((u) => !same(ou[u], b[u]) && !LAYOUT.has(u));
    // both moved it: ours stays
    const take = open.filter((u) => !(LAYOUT.has(u) && !same(ou[u], b[u]) && !(u === "path" && open.includes("ends"))));
    if (!take.length) return void applied++;
    push(
      { ...base, kind: "changed", state: clash.length ? "conflict" : "clean", layout: take.every((u) => LAYOUT.has(u)), label: label(theirs, t.x), details: take.map((u) => detail(u, ou[u], tu[u])), note: clash.length ? `Changed here too: ${clash.map((u) => (QUIET.has(u) ? nameOf(u) : `${nameOf(u)} is ${show(ou[u])}`)).join(", ")}` : undefined, needs: extra.needs?.(t.x, take), units: take },
      tu,
    );
  }

  /* symbols changed in place (same id, other terminals or drawing) */
  const symbolOf = (d: ElementDef | undefined) => (d ? { name: d.name, prims: d.prims, pins: d.pins, info: d.info, linkType: d.linkType, prefix: d.prefix } : null);
  for (const [id, d] of Object.entries(theirs.defs)) {
    const o = ours.defs[id], bs = bases.map((b) => b.defs[id]).filter(Boolean);
    if (!o || !bs.length || bs.some((b) => same(symbolOf(b), symbolOf(d))) || same(symbolOf(o), symbolOf(d))) continue;
    const mine = !bs.some((b) => same(symbolOf(b), symbolOf(o)));
    push({ key: `symbol:${id}`, area: "symbol", kind: "changed", state: mine ? "conflict" : "clean", layout: false, pageId: null, page: "Project", id, label: `Symbol “${d.name}”`, details: [same(bs[bs.length - 1].pins, d.pins) ? "drawing" : "terminals"], note: mine ? "Changed here too" : undefined, units: ["*"] }, symbolOf(d));
  }

  /* sheets */
  const pageIds = [...new Set([...theirs.pages.map((p) => p.id), ...B.flatMap((b) => [...b.pages.keys()])])];
  const wholePages = new Set<string>();
  for (const id of pageIds) {
    const t = T.pages.get(id), o = O.pages.get(id), inBase = B.some((b) => b.pages.has(id));
    const page = t ?? B.map((b) => b.pages.get(id)).filter(Boolean).pop()!;
    const base = { key: `page:${id}`, area: "page" as const, pageId: id, page: page.title, id, units: ["*"], layout: false };
    const parts = `${page.elements.filter((e) => theirs.defs[e.defId]?.name !== "volt_junction").length} components, ${page.wires.length} wires`;
    if (t && !inBase) {
      wholePages.add(id);
      if (o) applied++;
      else push({ ...base, kind: "added", state: "clean", label: `Sheet “${page.title}”`, details: [parts] }, page);
    } else if (!t && o) {
      wholePages.add(id);
      const was = B.map((b) => b.pages.get(id)).filter((x): x is Page => !!x);
      const touched = was.every((w) => !same(content(w), content(o)));
      push({ ...base, kind: "removed", state: touched ? "conflict" : "clean", label: `Sheet “${o.title}”`, details: [parts], note: touched ? "This sheet was changed here" : undefined }, "removed");
    } else if (!t) wholePages.add(id);
    else if (o) {
      item("page", `page:${id}`, (ix) => { const p = ix.pages.get(id); return p && { x: p, page: p }; }, (_d, p) => pageUnits(p), (_d, p) => `Sheet “${p.title}”`);
    }
  }

  /* what is on the sheets */
  const ids = (get: (ix: Index) => Map<string, unknown>) => [...new Set([...get(T).keys(), ...B.flatMap((b) => [...get(b).keys()])])];
  const onWhole = (get: (ix: Index) => Map<string, Found<unknown>>, id: string) => wholePages.has((get(T).get(id) ?? B.map((b) => get(b).get(id)).filter(Boolean).pop())!.page.id);
  const inOurs = (id: string) => O.el.has(id);
  const addedInTheirs = (id: string) => T.el.has(id) && !B.some((b) => b.el.has(id));
  const wiresAt = (test: (w: Wire) => boolean) => [...T.wire.values()].filter(({ x }) => test(x)).map(({ x }) => x.id).filter((id) => { const o = O.wire.get(id); return !o || !same(wireUnits(o.x).ends, wireUnits(T.wire.get(id)!.x).ends); });
  const wireNeeds = (w: Wire): string[] => {
    const out: string[] = [];
    for (const e of [w.a, w.b]) {
      if (e.k === "pin" && !inOurs(e.el) && addedInTheirs(e.el)) out.push(elKey(e.el));
      // a new connection point: every wire that meets there comes along
      if (e.k === "junction" && !O.junction.has(e.j)) for (const id of wiresAt((x) => [x.a, x.b].some((q) => q.k === "junction" && q.j === e.j))) if (id !== w.id) out.push(wireKey(id));
    }
    return out;
  };
  for (const id of ids((ix) => ix.el)) {
    if (onWhole((ix) => ix.el, id)) continue;
    const any = T.el.get(id) ?? B.map((b) => b.el.get(id)).find(Boolean)!;
    const def = theirs.defs[any.x.defId] ?? bases.map((b) => b.defs[any.x.defId]).find(Boolean);
    if (def?.name === "volt_junction") continue;
    item("element", elKey(id), (ix) => ix.el.get(id), elementUnits, refOf, {
      // another symbol has other terminals: its wires come along
      doubt: (e) => {
        const ref = e.info.label?.trim();
        const other = ref && theirs.defs[e.defId]?.linkType !== "next_report" && theirs.defs[e.defId]?.linkType !== "previous_report" ? (byRef.get(ref) ?? []).find((x) => !T.el.has(x.id) && !B.some((b) => b.el.has(x.id))) : undefined;
        return other ? `This version already has its own ${ref} (${ours.defs[other.defId]?.name ?? "component"})` : null;
      },
      needs: (e, ch) => [
        // it replaces another component with the same reference: that one goes
        ...(ch.includes("*") && e.info.label?.trim() ? (byRef.get(e.info.label.trim()) ?? []).filter((x) => !T.el.has(x.id) && B.some((b) => b.el.has(x.id))).map((x) => elKey(x.id)) : []),
        ...(ch.includes("symbol") ? wiresAt((w) => [w.a, w.b].some((q) => q.k === "pin" && q.el === id)).map(wireKey) : []),
      ],
    });
  }
  for (const id of ids((ix) => ix.wire)) {
    if (onWhole((ix) => ix.wire, id)) continue;
    item("wire", wireKey(id), (ix) => ix.wire.get(id), (_d, w) => wireUnits(w), (_d, w) => wireName(w), {
      needs: (w, ch) => (ch.includes("*") || ch.includes("ends") ? wireNeeds(w) : []),
      addable: (w) => {
        const gone = [w.a, w.b].find((e) => e.k === "pin" && !inOurs(e.el) && !addedInTheirs(e.el));
        return gone && gone.k === "pin" ? `${refOf(theirs, T.el.get(gone.el)?.x ?? ({ info: {}, defId: "" } as unknown as ElemInst))} is not in this version` : null;
      },
    });
  }
  // a changed connection to something that is not here cannot be taken
  for (const c of changes) {
    if (c.area !== "wire" || c.kind !== "changed" || !c.units.includes("ends") || c.state === "missing") continue;
    const w = T.wire.get(c.id)!.x;
    const gone = [w.a, w.b].find((e) => e.k === "pin" && !inOurs(e.el) && !addedInTheirs(e.el));
    if (gone && gone.k === "pin") ((c.state = "missing"), (c.note = `It now goes to ${refOf(theirs, T.el.get(gone.el)!.x)}, which is not in this version`));
  }
  for (const id of ids((ix) => ix.text)) if (!onWhole((ix) => ix.text, id)) item("text", `text:${id}`, (ix) => ix.text.get(id), (_d, t) => ({ text: t.text, position: [t.x, t.y], look: [t.role, t.override ?? null, t.rich ?? null] }), (_d, t) => `Text “${t.text.slice(0, 40)}”`);
  for (const id of ids((ix) => ix.shape)) if (!onWhole((ix) => ix.shape, id)) item("shape", `shape:${id}`, (ix) => ix.shape.get(id), (_d, s) => ({ position: s.pts, look: Object.fromEntries(Object.entries(s).filter(([k]) => k !== "id" && k !== "pts" && k !== "label" && k !== "qet")), text: s.label?.text ?? "" }), (_d, s) => (s.label?.text ? `Shape “${s.label.text.slice(0, 40)}”` : "Shape"));

  /* cables, terminal strips, settings */
  const lists = [["cable", "cables", "Cable"], ["strip", "terminalStrips", "Terminal strip"]] as const;
  for (const [area, prop, word] of lists) {
    type Row = { id: string; tag: string } & Record<string, unknown>;
    const get = (d: Doc) => (d[prop] ?? []) as unknown as Row[];
    for (const id of new Set([...get(theirs), ...bases.flatMap(get)].map((r) => r.id))) {
      const t = get(theirs).find((r) => r.id === id), b = bases.map((d) => get(d).find((r) => r.id === id)).filter((r): r is Row => !!r);
      const o = get(ours).find((r) => r.id === id) ?? get(ours).find((r) => r.tag === (t ?? b[0]).tag);
      const strip = (r: Row | undefined) => (r ? Object.fromEntries(Object.entries(r).filter(([k]) => k !== "id" && k !== "marks")) : null);
      const base = { key: `${area}:${id}`, area, pageId: null, page: "Project", id, label: `${word} ${(t ?? b[0]).tag}`, layout: false };
      if (t && b.some((x) => same(strip(x), strip(t)))) { if (b.length && same(strip(b[b.length - 1]), strip(t))) continue; }
      if (same(strip(t), strip(o))) { applied++; continue; }
      if (!t) {
        if (o) push({ ...base, kind: "removed", state: b.some((x) => same(strip(x), strip(o))) ? "clean" : "conflict", details: [], note: b.some((x) => same(strip(x), strip(o))) ? undefined : "Changed here too", units: ["*"] }, "removed");
        continue;
      }
      if (!b.length || !o) {
        push({ ...base, kind: b.length ? "changed" : "added", state: b.length ? "missing" : o ? "conflict" : "clean", details: [], note: b.length ? "Deleted in this version" : o ? `This version has its own ${(t ?? b[0]).tag}` : undefined, units: ["*"], ...(o ? { target: o.id } : {}) }, strip(t));
        continue;
      }
      const near = b.reduce((x, y) => (changedUnits(strip(y)!, strip(o)!).length <= changedUnits(strip(x)!, strip(o)!).length ? y : x));
      const ch = changedUnits(strip(near)!, strip(t)!).filter((k) => !same(o[k], t[k]));
      if (!ch.length) { applied++; continue; }
      const clash = ch.filter((k) => !same(o[k], near[k]));
      push({ ...base, kind: "changed", state: clash.length ? "conflict" : "clean", details: ch.map((k) => (typeof t[k] === "object" ? nameOf(k) : detail(k, o[k], t[k]))), note: clash.length ? `Changed here too: ${clash.map(nameOf).join(", ")}` : undefined, units: ch, target: o.id }, strip(t));
    }
  }
  const settings = [["wiring", "Wiring standard and display"], ["wireNumbering", "Wire numbering scheme"], ["numbering", "Reference numbering rules"], ["loads", "Load check limits"], ["styles", "Project styles"]] as const;
  for (const [k, label] of settings) {
    const t = theirs[k], o = ours[k], bs = bases.map((d) => d[k]);
    if (same(bs[bs.length - 1], t) || bs.every((b) => same(b, t))) continue;
    if (same(o, t)) { applied++; continue; }
    push({ key: `project:${k}`, area: "project", kind: "changed", state: bs.some((b) => same(b, o)) ? "clean" : "conflict", layout: k === "styles", pageId: null, page: "Project", id: k, label, details: [], note: bs.some((b) => same(b, o)) ? undefined : "Changed here too", units: ["*"] }, t);
  }

  // a change that needs something that cannot be taken cannot be taken either
  const byKey = new Map(changes.map((c) => [c.key, c]));
  for (const c of changes) c.needs = [...new Set(c.needs)].filter((k) => byKey.has(k));
  return { changes, applied };
}

/** what a sheet contains, without looks (is it still the sheet the lines had in common?) */
const content = (p: Page) => [p.elements.map((e) => [e.id, e.defId, e.info]).sort(), p.wires.map((w) => [w.id, endId(w.a), endId(w.b), w.label ?? null, w.section ?? null, w.insulation ?? null]).sort(), p.texts.map((t) => [t.id, t.text]).sort()];

/** keys plus everything they need */
export function withNeeds(plan: MergePlan, keys: Iterable<string>): Set<string> {
  const by = new Map(plan.changes.map((c) => [c.key, c]));
  const out = new Set<string>();
  const q = [...keys];
  for (let k = q.pop(); k !== undefined; k = q.pop()) {
    const c = by.get(k);
    if (!c || out.has(k) || c.state === "missing") continue;
    out.add(k);
    q.push(...c.needs);
  }
  return out;
}
/** what is ticked to begin with: everything that can be taken without a decision, except looks */
export const defaultPick = (plan: MergePlan) => plan.changes.filter((c) => (c.state === "clean" || c.state === "data") && !c.layout).map((c) => c.key);

/* ------------------------------------------------------------------ */
/* Apply                                                                */
/* ------------------------------------------------------------------ */

function takeElement(target: ElemInst, from: ElemInst, units: string[]) {
  const t = target as Record<string, unknown>, f = from as Record<string, unknown>;
  const put = (k: string) => (f[k] === undefined ? delete t[k] : (t[k] = copy(f[k])));
  for (const u of units) {
    if (u === "symbol") put("defId");
    else if (u === "position") ["x", "y", "rot", "mirror", "scale"].forEach(put);
    else if (u === "texts") put("texts");
    else if (u === "look") ELEMENT_LOOK.forEach((k) => put(k));
    else if (u === "links") put("links");
    else if (u === "mate") put("mate");
    else if (u === "no connect") put("noConnect");
    else if (u.startsWith("info.")) {
      const k = u.slice(5);
      if (from.info[k]) target.info[k] = from.info[k];
      else delete target.info[k];
    }
  }
}
function takeWire(target: Wire, from: Wire, units: string[]) {
  const t = target as Record<string, unknown>, f = from as Record<string, unknown>;
  const put = (k: string) => (f[k] === undefined ? delete t[k] : (t[k] = copy(f[k])));
  for (const u of units) {
    if (u === "ends") ["a", "b", "pts"].forEach(put);
    else if (u === "path") put("pts");
    else if (u === "look") put("override");
    else if (u === "labelPos") put("labelPos");
    else (WIRE_DATA[u as keyof typeof WIRE_DATA] ?? []).forEach((k) => put(k));
  }
}

/** Take the chosen changes (and what they need) into `ours`, in place. */
export function applyMerge(ours: Doc, theirs: Doc, plan: MergePlan, chosen: Iterable<string>): MergeResult {
  const keys = withNeeds(plan, chosen);
  const todo = plan.changes.filter((c) => keys.has(c.key));
  const T = indexOf(theirs);
  const notes: string[] = [];
  const touched = new Map<string, Set<string>>();
  const touch = (pageId: string, id: string) => void (touched.get(pageId) ?? touched.set(pageId, new Set()).get(pageId)!).add(id);
  const before = duplicateRefs(ours);
  const useDef = (id: string) => {
    const d = theirs.defs[id];
    if (d && !ours.defs[id]) ours.defs[id] = copy(d);
  };
  const find = <X extends { id: string }>(get: (p: Page) => X[], id: string): { x: X; page: Page } | null => {
    for (const page of ours.pages) {
      const x = get(page).find((q) => q.id === id);
      if (x) return { x, page };
    }
    return null;
  };
  const pick = (area: MergeArea, kind?: MergeChange["kind"]) => todo.filter((c) => c.area === area && (!kind || c.kind === kind));

  for (const c of pick("symbol")) ours.defs[c.id] = copy(theirs.defs[c.id]);
  for (const c of pick("page")) {
    const t = T.pages.get(c.id);
    if (c.kind === "added" && t) {
      const p = copy(t);
      // after the sheet it follows in theirs
      const order = [...theirs.pages].sort((a, b) => a.order - b.order);
      const prev = order.slice(0, order.findIndex((x) => x.id === t.id)).reverse().map((x) => ours.pages.find((q) => q.id === x.id)).find(Boolean);
      const at = prev ? prev.order + 0.5 : -0.5;
      p.order = at;
      ours.pages.push(p);
      [...ours.pages].sort((a, b) => a.order - b.order).forEach((x, i) => (x.order = i));
      for (const e of p.elements) useDef(e.defId);
      if (p.titleBlock.template && theirs.titleBlocks[p.titleBlock.template] && !ours.titleBlocks[p.titleBlock.template]) ours.titleBlocks[p.titleBlock.template] = copy(theirs.titleBlocks[p.titleBlock.template]);
      touch(p.id, p.id);
    } else if (c.kind === "removed") {
      const i = ours.pages.findIndex((p) => p.id === c.id);
      if (i >= 0 && ours.pages.length > 1) ours.pages.splice(i, 1);
      ours.pages.sort((a, b) => a.order - b.order).forEach((x, k) => (x.order = k));
    } else if (t) {
      const o = ours.pages.find((p) => p.id === c.id);
      if (!o) continue;
      for (const u of c.units) {
        if (u === "title") o.title = t.title;
        else if (u === "border") o.border = copy(t.border);
        else if (u === "cover") o.cover = copy(t.cover);
        else if (u === "title block") ((o.titleBlock.show = t.titleBlock.show), (o.titleBlock.template = t.titleBlock.template), theirs.titleBlocks[t.titleBlock.template] && (ours.titleBlocks[t.titleBlock.template] ??= copy(theirs.titleBlocks[t.titleBlock.template])));
        else if (u.startsWith("field.")) o.titleBlock.fields[u.slice(6)] = t.titleBlock.fields[u.slice(6)] ?? "";
      }
      touch(o.id, o.id);
    }
  }

  const moved = new Map<Page, Set<string>>();
  const mark = (p: Page, id: string) => void (moved.get(p) ?? moved.set(p, new Set()).get(p)!).add(id);
  for (const c of pick("element")) {
    if (c.kind === "removed") continue;
    const t = T.el.get(c.id);
    if (!t) continue;
    if (c.kind === "added") {
      const page = ours.pages.find((p) => p.id === t.page.id);
      if (!page || page.elements.some((e) => e.id === c.id)) continue;
      useDef(t.x.defId);
      page.elements.push(copy(t.x));
      ((delete page.elements[page.elements.length - 1].group), touch(page.id, c.id), mark(page, c.id));
    } else {
      const o = find((p) => p.elements, c.target ?? c.id);
      if (!o) continue;
      if (c.units.includes("symbol")) useDef(t.x.defId);
      takeElement(o.x, t.x, c.units);
      (touch(o.page.id, o.x.id), mark(o.page, o.x.id));
    }
  }

  const needJunction = (page: Page, e: WireEnd) => {
    if (e.k !== "junction" || page.junctions.some((j) => j.id === e.j)) return;
    const j = T.junction.get(e.j)?.x;
    if (j) page.junctions.push(copy(j));
  };
  for (const c of pick("wire")) {
    const o = find((p) => p.wires, c.id);
    if (c.kind === "removed") {
      if (o) (o.page.wires.splice(o.page.wires.indexOf(o.x), 1), touch(o.page.id, c.id));
      continue;
    }
    const t = T.wire.get(c.id);
    if (!t) continue;
    if (c.kind === "added") {
      const page = ours.pages.find((p) => p.id === t.page.id);
      if (!page || o) continue;
      const w = copy(t.x);
      delete w.group;
      page.wires.push(w);
      ([w.a, w.b].forEach((e) => needJunction(page, e)), touch(page.id, c.id));
    } else if (o) {
      takeWire(o.x, t.x, c.units);
      ([o.x.a, o.x.b].forEach((e) => needJunction(o.page, e)), touch(o.page.id, c.id));
    }
  }
  for (const c of pick("element", "removed")) {
    const o = find((p) => p.elements, c.id);
    if (!o) continue;
    let loose = 0;
    for (const w of o.page.wires) for (const k of ["a", "b"] as const) { const e = w[k]; if (e.k === "pin" && e.el === c.id) ((w[k] = { k: "free" }), loose++); }
    o.page.elements.splice(o.page.elements.indexOf(o.x), 1);
    if (loose) notes.push(`${refOf(ours, o.x)} was removed; ${loose} wire end${loose === 1 ? "" : "s"} here ${loose === 1 ? "is" : "are"} loose now`);
    touch(o.page.id, c.id);
  }

  for (const [area, prop] of [["text", "texts"], ["shape", "shapes"]] as const)
    for (const c of pick(area)) {
      const get = (p: Page) => p[prop] as { id: string }[];
      const o = find(get, c.id), t = (T[area] as Map<string, Found<{ id: string }>>).get(c.id);
      if (c.kind === "removed") o && get(o.page).splice(get(o.page).indexOf(o.x), 1);
      else if (t && o) Object.assign(o.x, copy(t.x));
      else if (t) { const page = ours.pages.find((p) => p.id === t.page.id); if (page) (get(page).push(copy(t.x)), touch(page.id, c.id)); }
    }

  for (const [area, prop] of [["cable", "cables"], ["strip", "terminalStrips"]] as const)
    for (const c of pick(area)) {
      const list = ((ours as Record<string, unknown>)[prop] ??= []) as ({ id: string } & Record<string, unknown>)[];
      const t = ((theirs[prop] ?? []) as unknown as ({ id: string } & Record<string, unknown>)[]).find((r) => r.id === c.id);
      const i = list.findIndex((r) => r.id === (c.target ?? c.id));
      if (c.kind === "removed") i >= 0 && list.splice(i, 1);
      else if (t && i < 0) list.push(copy(t));
      else if (t) for (const u of c.units[0] === "*" ? Object.keys(t).filter((k) => k !== "id") : c.units) t[u] === undefined ? delete list[i][u] : (list[i][u] = copy(t[u]));
    }
  for (const c of pick("project")) (ours as Record<string, unknown>)[c.id] = copy((theirs as Record<string, unknown>)[c.id]);

  /* ---------- put it together ---------- */
  const els = new Map<string, { e: ElemInst; def?: ElementDef }>();
  for (const p of ours.pages) for (const e of p.elements) els.set(e.id, { e, def: ours.defs[e.defId] });
  for (const page of ours.pages) {
    const here = new Set(page.elements.map((e) => e.id));
    // links and mates to things that did not come along
    for (const e of page.elements) {
      if (e.links?.some((l) => !els.has(l))) (e.links = e.links.filter((l) => els.has(l))).length || delete e.links;
      if (e.mate && !els.has(e.mate.id)) delete e.mate;
      const o = e.mate && els.get(e.mate.id)!.e;
      if (o && o.mate?.id !== e.id && touched.get(page.id)?.has(e.id)) o.mate = { id: e.id, gender: e.mate!.gender === "male" ? "female" : "male" };
      for (const l of e.links ?? []) { const x = els.get(l)!.e; if (!x.links?.includes(e.id) && touched.get(page.id)?.has(e.id)) x.links = [...(x.links ?? []), e.id]; }
    }
    if (!touched.has(page.id)) continue;
    for (const w of page.wires)
      for (const k of ["a", "b"] as const) {
        const e = w[k];
        const bad = (e.k === "pin" && (!here.has(e.el) || !els.get(e.el)?.def?.pins.some((p) => p.id === e.pin))) || (e.k === "junction" && !page.junctions.some((j) => j.id === e.j));
        if (bad) ((w[k] = { k: "free" }), notes.push(`${wireName(w)} on “${page.title}” has a loose end: what it connected to is not here`));
      }
    // wires follow the components that moved; a new wire between things that sit elsewhere here is routed again
    refreshAttached(ours, page, moved.get(page) ?? new Set());
    for (const w of page.wires) {
      if (!touched.get(page.id)!.has(w.id)) continue;
      const a = endPoint(ours, page, w.a), b = endPoint(ours, page, w.b);
      const off = (p: { x: number; y: number } | null, q: { x: number; y: number } | undefined) => !!p && !!q && Math.hypot(p.x - q.x, p.y - q.y) > 0.5;
      if (off(a, w.pts[0]) || off(b, w.pts[w.pts.length - 1])) w.pts = orthoRoute(a ?? w.pts[0], b ?? w.pts[w.pts.length - 1]);
    }
    const used = new Set(page.wires.flatMap((w) => [w.a, w.b]).flatMap((e) => (e.k === "junction" ? [e.j] : [])));
    page.junctions = page.junctions.filter((j) => used.has(j.id) || T.junction.has(j.id));
  }
  const dup = [...duplicateRefs(ours)].filter(([ref]) => !before.has(ref)).map(([ref]) => ref);
  if (dup.length) notes.push(`${dup.length === 1 ? "Reference" : "References"} ${dup.join(", ")} now ${dup.length === 1 ? "exists" : "exist"} twice: both lines used ${dup.length === 1 ? "it" : "them"} for different components — rename one`);
  return { applied: todo.length, touched: [...touched].map(([pageId, s]) => ({ pageId, ids: [...s] })), notes: [...new Set(notes)] };
}
