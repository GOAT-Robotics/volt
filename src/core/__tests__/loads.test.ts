import { describe, expect, it } from "vitest";
import { checkLoads, converterRating, loadReport, parseLoad, suggestLoad, LOAD_FIELD } from "../loads";
import { checkElectrical } from "../erc";
import { joinsDifferentGroups, terminalGroups } from "../contacts";
import { partIndex, type Part } from "../parts";
import { newElement } from "../ops";
import type { Doc, ElemInst, ElementDef, Page, Wire } from "../model";
import { mkDef, mkDoc } from "./helpers";

const P = (names: string[]) => names.map((name, i) => ({ id: name, x: i * 10, y: 0, orient: "n" as const, name, number: "" }));
const battery = mkDef("bat", P(["+", "-"]), { name: "Battery 48 V" });
const fuse = mkDef("fuse", [{ id: "1", x: 0, y: 0, orient: "n", number: "1" }, { id: "2", x: 0, y: 9, orient: "s", number: "2" }], { name: "Fuse" });
const mcb2 = mkDef("mcb", ["1", "2", "3", "4"].map((id, i) => ({ id, x: i * 10, y: 0, orient: "n" as const, number: id })), { name: "DC circuit breaker 2-pole" });
const contactor = mkDef("cont", ["A1", "A2", "1", "2", "13", "14"].map((id, i) => ({ id, x: i * 10, y: 0, orient: "n" as const, number: id })), { name: "Contactor" });
const dcdc = mkDef("dcdc", P(["IN+", "IN-", "OUT+", "OUT-"]), { name: "DC/DC converter" });
const motor = mkDef("motor", P(["DC+", "DC-"]), { name: "Drive" });
const ipc = mkDef("ipc", P(["+24V", "0V"]), { name: "Industrial PC" });
const terminal = mkDef("term", [{ id: "1", x: 0, y: 0, orient: "n", number: "1" }, { id: "2", x: 0, y: 9, orient: "s", number: "1" }], { name: "Terminal, feed-through", linkType: "terminal" });

let n = 0;
const add = (doc: Doc, page: Page, def: ElementDef, label: string, info: Record<string, string> = {}) => {
  const e = newElement(doc, page, def, { x: 100 * ++n, y: 100 });
  e.info = { ...e.info, label, ...info };
  return e;
};
const wire = (page: Page, a: ElemInst, pa: string, b: ElemInst, pb: string, extra: Partial<Wire> = {}) => {
  const w: Wire = { id: `w${++n}`, a: { k: "pin", el: a.id, pin: pa }, b: { k: "pin", el: b.id, pin: pb }, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], section: "4 mm²", length: "1 m", ...extra };
  page.wires.push(w);
  return w;
};

/** 48 V battery → 2-pole breaker → F1 → motor; → F2 → DC/DC → PC and coil K1 */
function robot(o: { motor?: string; pc?: string; f1?: string } = {}) {
  const { doc, page } = mkDoc();
  const g = add(doc, page, battery, "G1", { rating: "48 V 60 Ah" }), q = add(doc, page, mcb2, "Q1", { rating: "40 A" });
  const f1 = add(doc, page, fuse, "F1", { rating: o.f1 ?? "25 A" }), f2 = add(doc, page, fuse, "F2", { rating: "10 A" });
  const m = add(doc, page, motor, "M1", o.motor ? { [LOAD_FIELD]: o.motor } : {});
  const t = add(doc, page, dcdc, "T1", { rating: "48 V / 24 V 12.5 A" }), a = add(doc, page, ipc, "A1", o.pc ? { [LOAD_FIELD]: o.pc } : {});
  wire(page, g, "+", q, "1");
  wire(page, g, "-", q, "3");
  wire(page, q, "2", f1, "1");
  wire(page, q, "2", f2, "1");
  wire(page, f1, "2", m, "DC+");
  wire(page, m, "DC-", q, "4");
  wire(page, f2, "2", t, "IN+");
  wire(page, t, "IN-", q, "4");
  wire(page, t, "OUT+", a, "+24V");
  wire(page, t, "OUT-", a, "0V");
  return { doc, page, g, q, f1, f2, m, t, a };
}

describe("reading currents", () => {
  it("amps, milliamps, watts", () => {
    expect(parseLoad("3.5 A", null)).toBe(3.5);
    expect(parseLoad("500 mA", null)).toBe(0.5);
    expect(parseLoad("84 W", 24)).toBe(3.5);
    expect(parseLoad("84 W", null)).toBeNull();
    expect(parseLoad("2", null)).toBe(2);
    for (const bad of ["", "24 V", "5 m", "n/a", "45 Ah"]) expect(parseLoad(bad, 24), bad).toBeNull();
  });
  it("suggests from a rating, never a contact rating or a battery capacity", () => {
    expect(suggestLoad("BOXER-6617 24 V 3.5 A", 24)?.amps).toBe(3.5);
    expect(suggestLoad("coil 24 V DC, 5.4 W", 24)?.amps).toBeCloseTo(0.225);
    expect(suggestLoad("coil 24 V DC 9 mA · 1 CO AgSnO 6 A, DC13 2 A", 24)?.amps).toBeCloseTo(0.009);
    expect(suggestLoad("3 NO safety contacts, 6 A per contact", 24)).toBeNull();
    expect(suggestLoad("LiFePO4 52 V 45 Ah", 52)).toBeNull();
  });
  it("converter ratings", () => {
    expect(converterRating("IN 30-60 V / OUT 24 V 360 W", 24)).toBe(15);
    expect(converterRating("RSD-300C-24, 24 V 12.5 A", 24)).toBe(12.5);
    expect(converterRating("nothing", 24)).toBeNull();
  });
});

describe("terminal groups", () => {
  it("coil, poles, contacts, changeover", () => {
    const relay = mkDef("r", ["A1", "A2", "11", "12", "14"].map((id) => ({ id, x: 0, y: 0, orient: "n" as const, number: id })), { name: "Relay" });
    expect(terminalGroups(relay).map((g) => [g.kind, g.pins.join()])).toEqual([["coil", "A1,A2"], ["contact", "11,12,14"]]);
    expect(joinsDifferentGroups(relay, ["A2", "11"])).toBe(true);
    expect(joinsDifferentGroups(relay, ["11", "14"])).toBe(false);
    expect(joinsDifferentGroups(contactor, ["A1", "13"])).toBe(true);
    expect(joinsDifferentGroups(contactor, ["A1", "A2"])).toBe(false);
    expect(joinsDifferentGroups(ipc, ["+24V", "0V"])).toBeNull();
  });
  it("self-hold and common rails are not reported as shorts, a bypassed contact is", () => {
    const { doc, page } = mkDoc();
    const k = add(doc, page, contactor, "K1"), f = add(doc, page, fuse, "F1");
    wire(page, k, "A1", f, "1");
    wire(page, f, "1", k, "13");
    expect(checkElectrical(doc).filter((x) => x.code === "erc.selfShort")).toEqual([]);
    wire(page, k, "14", f, "1");
    const s = checkElectrical(doc).filter((x) => x.code === "erc.selfShort");
    expect(s).toHaveLength(1);
    expect(s[0].fact).toBe("13=14=a1");
  });
});

describe("loads", () => {
  it("says nothing until a consumer has a current", () => {
    const { doc } = robot();
    expect(checkLoads(doc)).toEqual([]);
    expect(loadReport(doc).active).toBe(false);
  });

  it("adds up what is behind each fuse and the converter's own input current", () => {
    const { doc } = robot({ motor: "20 A", pc: "4 A" });
    const r = loadReport(doc);
    expect(r.sources.map((s) => [s.ref, s.volts])).toEqual([["G1", 48], ["T1", 24]]);
    const by = Object.fromEntries(r.protections.map((p) => [p.ref, p]));
    expect(by.F1).toMatchObject({ rated: 25, amps: 20, consumers: ["M1"], unknown: [] });
    // 4 A at 24 V = 96 W, at 90 % efficiency from 48 V = 2.222 A
    expect(by.F2.amps).toBeCloseTo(2.222, 2);
    expect(by.Q1.amps).toBeCloseTo(22.222, 2);
    expect(by.T1).toMatchObject({ kind: "converter", rated: 12.5, amps: 4 });
    expect(checkLoads(doc)).toEqual([]);
  });

  it("overload is an error, little reserve a warning", () => {
    const over = checkLoads(robot({ motor: "30 A" }).doc).find((f) => f.code === "load.fuse")!;
    expect(over).toMatchObject({ level: "error", category: "load" });
    expect(over.message).toBe("F1 (25 A) carries 30 A");
    const near = checkLoads(robot({ motor: "22 A" }).doc).find((f) => f.code === "load.fuseHeadroom")!;
    expect(near.level).toBe("warning");
    // Q1 also feeds the PC, whose current is not known: the sum is a lower bound and says so
    const q = checkLoads(robot({ motor: "45 A", f1: "63 A" }).doc).find((f) => f.message.startsWith("Q1"))!;
    expect(q.message).toMatch(/at least: T1 has no load current/);
  });

  it("wires that carry more than their size allows", () => {
    const { doc, m } = robot({ motor: "24 A" });
    const f = checkLoads(doc).filter((x) => x.code === "load.wire");
    expect(f.length).toBeGreaterThan(0);
    expect(f[0].message).toMatch(/carries 24 A; 4 mm² carries about 23 A/);
    expect(m.id).toBeTruthy();
  });

  it("voltage drop there and back, at least while a length is missing", () => {
    const { doc, page } = robot({ motor: "20 A" });
    const d = loadReport(doc).drops.find((x) => x.ref === "M1")!;
    // G1–Q1–F1–M1 and back M1–Q1–G1: 3 + 2 wires of 1 m, 4 mm², 20 A
    expect(d.drop).toBeCloseTo((0.0225 / 4) * 5 * 20, 3);
    expect(d).toMatchObject({ missing: 0, mirrored: false, volts: 48 });
    for (const w of page.wires) w.length = "6 m";
    const f = checkLoads(doc).find((x) => x.code === "load.drop")!;
    expect(f.message).toMatch(/Voltage drop from G1 to M1 is 3\.375 V \(7 % of 48 V, limit 5 %\)/);
    delete page.wires[0].length;
    expect(checkLoads(doc).find((x) => x.code === "load.drop")!.message).toMatch(/is at least/);
    doc.loads = { maxDrop: 10 };
    expect(checkLoads(doc).some((x) => x.code === "load.drop")).toBe(false);
  });

  it("follows closed contacts and bridged terminals", () => {
    const { doc, page } = mkDoc();
    const g = add(doc, page, battery, "G1"), k = add(doc, page, contactor, "K1"), m = add(doc, page, motor, "M1", { [LOAD_FIELD]: "5 A" }), f = add(doc, page, fuse, "F1", { rating: "4 A" });
    const [t1, t2] = ["1", "2"].map((i) => add(doc, page, terminal, `X1:${i}`));
    doc.terminalStrips = [{ id: "s", tag: "X1", sep: ":", rows: [{ num: "1", bridge: true }, { num: "2" }] }];
    wire(page, g, "+", f, "1");
    wire(page, f, "2", k, "1");
    wire(page, k, "2", t1, "1");
    wire(page, t2, "2", m, "DC+");
    expect(loadReport(doc).protections[0]).toMatchObject({ ref: "F1", amps: 5 });
    delete doc.terminalStrips[0].rows[0].bridge;
    expect(loadReport(doc).consumers.find((c) => c.ref === "M1")!.source).toBeNull();
  });

  it("takes the current of a part from the parts list; the component's own value wins", () => {
    const parts = partIndex([{ id: "p", partNumber: "BOXER-6617", aliases: [], loadA: 3.5, status: "APPROVED" } as unknown as Part]);
    const { doc, a } = robot({ motor: "1 A" });
    a.info.manufacturer_reference = "boxer 6617";
    const pc = () => loadReport(doc, { parts }).consumers.find((c) => c.ref === "A1")!;
    expect(pc()).toMatchObject({ amps: 3.5, from: "part" });
    a.info[LOAD_FIELD] = "2 A";
    expect(pc()).toMatchObject({ amps: 2, from: "field" });
  });

  it("says why it cannot follow a supply", () => {
    const { doc, page } = mkDoc();
    add(doc, page, mkDef("x", ["a", "b", "c", "d"].map((id) => ({ id, x: 0, y: 0, orient: "n" as const, number: "" })), { name: "DC/DC converter" }), "T9");
    expect(loadReport(doc).notes[0]).toMatch(/^T9: Volt cannot tell its supply terminals apart/);
  });
});
