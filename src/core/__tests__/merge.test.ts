import { describe, expect, it } from "vitest";
import { applyMerge, defaultPick, planMerge, withNeeds, type MergeChange, type MergePlan } from "../merge";
import { addWire, newElement } from "../ops";
import { newPage } from "../doc";
import { toScene } from "../geometry";
import { projectNets } from "../erc";
import type { Doc, ElemInst, ElementDef, Page, Wire } from "../model";
import { expectWiresConsistent, fourPin, mkDoc, twoPin } from "./helpers";

const relay = twoPin("relay", { name: "Relay" });
const lamp = twoPin("lamp", { name: "Lamp" });
const clone = (d: Doc): Doc => JSON.parse(JSON.stringify(d)) as Doc;
const pg = (d: Doc, i = 0) => d.pages[i];
const add = (doc: Doc, page: Page, def: ElementDef, label: string, x: number, y = 105) => {
  const e = newElement(doc, page, def, { x, y });
  e.info.label = label;
  return e;
};
const wire = (doc: Doc, page: Page, a: ElemInst, pa: string, b: ElemInst, pb: string, extra: Partial<Wire> = {}) => {
  const at = (e: ElemInst, p: string) => toScene(e, doc.defs[e.defId].pins.find((q) => q.id === p)!);
  const p1 = at(a, pa), p2 = at(b, pb);
  return addWire(page, { k: "pin", el: a.id, pin: pa, p: p1 }, { k: "pin", el: b.id, pin: pb, p: p2 }, [p1, { x: p1.x, y: p2.y }, p2], extra)!;
};
const find = (d: Doc, ref: string) => d.pages.flatMap((p) => p.elements).find((e) => e.info.label === ref)!;
const change = (p: MergePlan, test: (c: MergeChange) => boolean) => p.changes.find(test)!;
const all = (p: MergePlan) => p.changes.map((c) => c.key);
const nets = (d: Doc) => projectNets(d).nets.map((n) => n.pins.map((x) => `${x.el}/${x.pin}`).sort().join()).sort();

/** K1 – K2 – K3 in a row */
function base() {
  const { doc, page } = mkDoc();
  const [k1, k2, k3] = [1, 2, 3].map((i) => add(doc, page, relay, `K${i}`, 5 + i * 100));
  wire(doc, page, k1, "2", k2, "1", { label: "101" });
  wire(doc, page, k2, "2", k3, "1", { label: "102" });
  return doc;
}

describe("planMerge / applyMerge", () => {
  it("taking everything into an untouched copy gives theirs", () => {
    const b = base(), t = clone(b), o = clone(b);
    const p = pg(t);
    const h = add(t, p, lamp, "H1", 505);
    wire(t, p, find(t, "K3"), "2", h, "1", { label: "103", section: "0.5 mm²" });
    find(t, "K1").info.manufacturer_reference = "2966171";
    p.wires.find((w) => w.label === "101")!.section = "1 mm²";
    p.elements = p.elements.filter((e) => e.info.label !== "K2");
    p.wires = p.wires.filter((w) => w.label !== "102" && w.label !== "101");
    t.cables = [{ id: "c1", tag: "W1", cores: [{ name: "1" }] }];
    const plan = planMerge([b], t, o);
    expect(plan.changes.every((c) => c.state === "clean")).toBe(true);
    const r = applyMerge(o, t, plan, all(plan));
    expect(r.notes).toEqual([]);
    expect(nets(o)).toEqual(nets(t));
    expect(find(o, "K1").info.manufacturer_reference).toBe("2966171");
    expect(o.cables?.[0].tag).toBe("W1");
    expect(planMerge([b], t, o).changes).toEqual([]);
    expectWiresConsistent(o, pg(o));
  });

  it("different properties of one component merge; the same property is a conflict that theirs wins only when taken", () => {
    const b = base(), t = clone(b), o = clone(b);
    find(t, "K1").info.rating = "24 V";
    find(t, "K2").info.rating = "24 V";
    find(o, "K1").info.manufacturer = "Finder";
    find(o, "K2").info.rating = "48 V";
    const plan = planMerge([b], t, o);
    const k1 = change(plan, (c) => c.label === "K1"), k2 = change(plan, (c) => c.label === "K2");
    expect([k1.state, k2.state]).toEqual(["clean", "conflict"]);
    expect(k2.note).toMatch(/rating is 48 V/);
    expect(defaultPick(plan)).toEqual([k1.key]);
    applyMerge(o, t, plan, defaultPick(plan));
    expect(find(o, "K1").info).toMatchObject({ rating: "24 V", manufacturer: "Finder" });
    expect(find(o, "K2").info.rating).toBe("48 V");
    applyMerge(o, t, plan, [k2.key]);
    expect(find(o, "K2").info.rating).toBe("24 V");
  });

  it("renaming here does not lose the component", () => {
    const b = base(), t = clone(b), o = clone(b);
    find(t, "K1").info.rating = "24 V";
    find(o, "K1").info.label = "K99";
    const plan = planMerge([b], t, o);
    applyMerge(o, t, plan, defaultPick(plan));
    expect(find(o, "K99").info.rating).toBe("24 V");
  });

  it("when both moved a component ours stays, without a conflict", () => {
    const b = base(), t = clone(b), o = clone(b);
    find(t, "K1").x += 50;
    find(o, "K1").x += 20;
    expect(planMerge([b], t, o).changes.filter((c) => c.area === "element")).toEqual([]);
    // moved only there: offered as layout, not ticked
    const o2 = clone(b), p2 = planMerge([b], t, o2);
    expect(change(p2, (c) => c.label === "K1")).toMatchObject({ state: "clean", layout: true });
    expect(defaultPick(p2)).toEqual([]);
    applyMerge(o2, t, p2, all(p2));
    expectWiresConsistent(o2, pg(o2));
  });

  it("a new wire brings the component it goes to, and is routed to where things are here", () => {
    const b = base(), t = clone(b), o = clone(b);
    const h = add(t, pg(t), lamp, "H1", 505);
    const w = wire(t, pg(t), find(t, "K3"), "2", h, "1", { label: "103" });
    find(o, "K3").y += 200;
    for (const x of pg(o).wires) x.pts = []; // geometry is rebuilt from the attachments
    pg(o).wires = [];
    const plan = planMerge([b], t, o);
    const c = change(plan, (x) => x.id === w.id);
    expect([...withNeeds(plan, [c.key])].sort()).toEqual([`element:${h.id}`, `wire:${w.id}`].sort());
    applyMerge(o, t, plan, [c.key]);
    expect(find(o, "H1")).toBeTruthy();
    expectWiresConsistent(o, pg(o));
  });

  it("a new connection point brings every wire that meets there", () => {
    const b = base(), t = clone(b), o = clone(b);
    const page = pg(t), h = add(t, page, lamp, "H1", 505, 305);
    const old = page.wires.find((w) => w.label === "101")!;
    page.junctions.push({ id: "j1", x: 150, y: 125 });
    const keep = old.b;
    old.b = { k: "junction", j: "j1" };
    page.wires.push({ ...JSON.parse(JSON.stringify(old)), id: "w-new", a: { k: "junction", j: "j1" }, b: keep });
    page.wires.push({ id: "w-lamp", a: { k: "junction", j: "j1" }, b: { k: "pin", el: h.id, pin: "1" }, pts: [{ x: 150, y: 125 }, { x: 505, y: 285 }] });
    const plan = planMerge([b], t, o);
    applyMerge(o, t, plan, ["wire:w-lamp"]);
    expect(nets(o)).toEqual(nets(t));
  });

  it("what was deleted or redrawn here", () => {
    const b = base(), t = clone(b), o = clone(b);
    find(t, "K1").info.manufacturer_reference = "A";
    find(t, "K2").info.manufacturer_reference = "B";
    find(t, "K3").info.manufacturer_reference = "C";
    for (const w of ["K1", "K2", "K3"]) pg(o).elements = pg(o).elements.filter((e) => e.info.label !== w);
    pg(o).wires = [];
    const again = add(o, pg(o), relay, "K1", 905); // redrawn, same symbol
    add(o, pg(o), lamp, "K2", 1005); // the reference means something else here
    const plan = planMerge([b], t, o);
    const st = Object.fromEntries(plan.changes.filter((c) => c.area === "element").map((c) => [c.label, c]));
    expect(st.K1.state).toBe("data");
    expect(st.K2).toMatchObject({ state: "conflict" });
    expect(st.K2.note).toMatch(/K2 here is “Lamp”, there “Relay”/);
    expect(st.K3).toMatchObject({ state: "missing", note: "Deleted in this version" });
    applyMerge(o, t, plan, all(plan).filter((k) => k !== st.K2.key));
    expect(again.info.manufacturer_reference).toBe("A");
    expect(pg(o).elements).toHaveLength(2);
  });

  it("the same reference for a new component on both sides needs a decision and is reported", () => {
    const b = base(), t = clone(b), o = clone(b);
    add(t, pg(t), relay, "K9", 705);
    add(o, pg(o), lamp, "K9", 805);
    const plan = planMerge([b], t, o);
    const c = change(plan, (x) => x.label === "K9");
    expect(c.state).toBe("conflict");
    expect(c.note).toMatch(/already has its own K9 \(Lamp\)/);
    expect(applyMerge(o, t, plan, [c.key]).notes[0]).toMatch(/K9 now exists twice/);
  });

  it("adding to a sheet that was redrawn here needs a decision", () => {
    const b = base();
    for (let i = 4; i < 9; i++) add(b, pg(b), relay, `K${i}`, i * 100);
    const t = clone(b), o = clone(b);
    add(t, pg(t), lamp, "H1", 1205);
    pg(o).elements = [];
    pg(o).wires = [];
    const c = change(planMerge([b], t, o), (x) => x.label === "H1");
    expect(c.state).toBe("conflict");
    expect(c.note).toMatch(/redrawn here \(0 of 10/);
  });

  it("removing a component leaves wires that only exist here with a loose end, and says so", () => {
    const b = base(), t = clone(b), o = clone(b);
    pg(t).elements = pg(t).elements.filter((e) => e.info.label !== "K2");
    pg(t).wires = [];
    const h = add(o, pg(o), lamp, "H1", 505, 305);
    wire(o, pg(o), find(o, "K2"), "1", h, "1", { label: "mine" });
    const plan = planMerge([b], t, o);
    const r = applyMerge(o, t, plan, defaultPick(plan));
    expect(find(o, "K2")).toBeUndefined();
    expect(r.notes.join()).toMatch(/K2 was removed; 1 wire end here is loose/);
    expect(pg(o).wires.map((w) => w.label)).toEqual(["mine"]);
  });

  it("new sheets come with their symbols, in place", () => {
    const b = base(), t = clone(b), o = clone(b);
    const p = newPage(1, "Lifter");
    t.pages.push(p);
    add(t, p, fourPin("drv", { name: "Driver" }), "U1", 105);
    o.pages.push(newPage(1, "Customer"));
    const plan = planMerge([b], t, o);
    applyMerge(o, t, plan, defaultPick(plan));
    expect([...o.pages].sort((x, y) => x.order - y.order).map((x) => x.title)).toEqual([pg(b).title, "Lifter", "Customer"]);
    expect(o.defs.drv.name).toBe("Driver");
  });

  it("an earlier merge is not a conflict later, and what was left out is remembered", () => {
    const b = base(), v2 = clone(b), o = clone(b);
    find(v2, "K1").info.rating = "24 V";
    find(v2, "K2").info.rating = "24 V";
    const p1 = planMerge([b], v2, o);
    const k1 = change(p1, (c) => c.label === "K1"), k2 = change(p1, (c) => c.label === "K2");
    applyMerge(o, v2, p1, [k1.key]);
    // v3 changes K1 again and leaves K2 alone
    const v3 = clone(v2);
    find(v3, "K1").info.rating = "24 V DC, 6 A";
    const p2 = planMerge([b, v2], v3, o, { skipped: [k2.mark] });
    expect(change(p2, (c) => c.label === "K1")).toMatchObject({ state: "clean" });
    expect(change(p2, (c) => c.label === "K2")).toMatchObject({ state: "skipped" });
    expect(defaultPick(p2)).toEqual([change(p2, (c) => c.label === "K1").key]);
    // … until it changes there again
    find(v3, "K2").info.rating = "48 V";
    expect(change(planMerge([b, v2], v3, o, { skipped: [k2.mark] }), (c) => c.label === "K2").state).toBe("clean");
  });

  it("what was left out stays on offer, also when the version did not move on", () => {
    const b = base(), v2 = clone(b), o = clone(b);
    find(v2, "K1").info.rating = "24 V";
    find(o, "K1").info.rating = "48 V"; // this version has its own
    add(v2, pg(v2), relay, "K9", 705);
    const p1 = planMerge([b], v2, o);
    const k1 = change(p1, (c) => c.label === "K1"), k9 = change(p1, (c) => c.label === "K9");
    expect([k1.state, k9.state]).toEqual(["conflict", "clean"]);
    const p2 = planMerge([b, v2], v2, o, { skipped: [k1.mark, k9.mark] });
    expect(change(p2, (c) => c.label === "K1")).toMatchObject({ state: "skipped", details: k1.details });
    expect(change(p2, (c) => c.label === "K9")).toMatchObject({ state: "skipped", kind: "added" });
    // and it can still be taken
    applyMerge(o, v2, p2, [k9.key]);
    expect(find(o, "K9").info.label).toBe("K9");
  });

  it("texts the editor adds by itself are not changes", () => {
    const b = base(), t = clone(b), o = clone(b);
    for (const e of pg(t).elements) e.texts = [];
    expect(planMerge([b], t, o).changes).toEqual([]);
  });
});
