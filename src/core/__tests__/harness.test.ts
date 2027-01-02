import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { buildHarness, harnessGaps, harnessTables, harnessXlsx, normLength, parseLength, setWireLengths, wireRuns } from "../harness";
import { partIndex, type Part } from "../parts";
import { newElement } from "../ops";
import { newPage } from "../doc";
import { linkReports } from "../reports";
import { setMate } from "../mating";
import type { Doc, ElemInst, Page, Wire } from "../model";
import { mkDef, mkDoc, twoPin } from "./helpers";

const dev = twoPin("dev", { name: "Relay" });
const socket = mkDef("sock", [{ id: "1", x: 0, y: -20, orient: "n", number: "1" }, { id: "2", x: 10, y: -20, orient: "n", number: "2", name: "CAN_H" }], { name: "Socket 2-pole (female)", category: "Connectors" });
const plug = mkDef("plug", [{ id: "1", x: 0, y: 20, orient: "s", number: "1" }, { id: "2", x: 10, y: 20, orient: "s", number: "2" }], { name: "Plug 2-pole (male)", category: "Connectors" });
const going = mkDef("go", [{ id: "1", x: 0, y: 0, orient: "w" }], { name: "Going arrow", linkType: "next_report" });
const coming = mkDef("come", [{ id: "1", x: 0, y: 0, orient: "e" }], { name: "Coming arrow", linkType: "previous_report" });

let n = 0;
const add = (doc: Doc, page: Page, def: typeof dev, label: string, info: Record<string, string> = {}) => {
  const e = newElement(doc, page, def, { x: 100 * ++n, y: 100 });
  e.info = { ...e.info, label, ...info };
  return e;
};
const wire = (page: Page, a: ElemInst | null, pa: string, b: ElemInst | null, pb: string, extra: Partial<Wire> = {}): Wire => {
  const w: Wire = { id: `w${++n}`, a: a ? { k: "pin", el: a.id, pin: pa } : { k: "free" }, b: b ? { k: "pin", el: b.id, pin: pb } : { k: "free" }, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], ...extra };
  page.wires.push(w);
  return w;
};

describe("lengths", () => {
  it("reads what people write", () => {
    expect(parseLength("1.2 m")).toBe(1.2);
    expect(parseLength("850mm")).toBe(0.85);
    expect(parseLength("0,5 m")).toBe(0.5);
    expect(parseLength("3 ft")).toBeCloseTo(0.9144);
    expect(parseLength("850")).toBe(0.85); // a wire: millimetres
    expect(parseLength("2")).toBe(2);
    expect(parseLength("25", "cable")).toBe(25); // a cable: metres
    for (const bad of ["", "long", "0", "-3 m", "1 m 20"]) expect(parseLength(bad), bad).toBeNull();
    expect(normLength("850")).toBe("850 mm");
    expect(normLength("1200")).toBe("1.2 m");
    expect(normLength("120 cm")).toBe("120 cm");
    expect(normLength("abc")).toBeUndefined();
  });
});

describe("physical wires", () => {
  it("a wire drawn over two sheets is one wire with its real ends", () => {
    const { doc, page } = mkDoc();
    const p2 = newPage(1, "Two");
    doc.pages.push(p2);
    const k1 = add(doc, page, dev, "K1"), k2 = add(doc, p2, dev, "K2");
    const g = add(doc, page, going, "24V"), c = add(doc, p2, coming, "24V");
    linkReports(doc, g.id, c.id);
    const w1 = wire(page, k1, "2", g, "1", { label: "101", section: "1.5 mm2" });
    const w2 = wire(p2, c, "1", k2, "1", { label: "101", section: "1.5 mm²", length: "2 m" });
    expect(wireRuns(doc)).toHaveLength(1);
    const h = buildHarness(doc);
    expect(h.wires).toHaveLength(1);
    expect(h.wires[0]).toMatchObject({ number: "101", length: 2, section: "1.5 mm²", sheets: [1, 2] });
    expect([h.wires[0].a.address, h.wires[0].b.address].sort()).toEqual(["K1:2", "K2:1"]);
    // the length belongs to the whole wire, whichever part it is set on
    expect(setWireLengths(doc, new Map([[w1.id, "3 m"]]))).toBe(1);
    expect([w1.length, w2.length].filter(Boolean)).toEqual(["3 m"]);
    expect(buildHarness(doc).cut[0]).toMatchObject({ count: 1, total: 3, missing: 0 });
  });

  it("an arrow that feeds two sheets is not one wire", () => {
    const { doc, page } = mkDoc();
    const k = [1, 2, 3].map((i) => add(doc, page, dev, `K${i}`));
    const g = add(doc, page, going, "0V"), c1 = add(doc, page, coming, "0V"), c2 = add(doc, page, coming, "0V");
    linkReports(doc, g.id, c1.id);
    linkReports(doc, g.id, c2.id);
    wire(page, k[0], "1", g, "1");
    wire(page, c1, "1", k[1], "1");
    wire(page, c2, "1", k[2], "1");
    expect(buildHarness(doc).wires).toHaveLength(3);
  });

  it("splices end wires; a two-wire junction does not", () => {
    const { doc, page } = mkDoc();
    const k = [1, 2, 3].map((i) => add(doc, page, dev, `K${i}`));
    page.junctions.push({ id: "j1", x: 0, y: 0 }, { id: "j2", x: 0, y: 0 });
    const J = (j: string) => ({ k: "junction", j }) as const;
    wire(page, k[0], "1", null, "").b = J("j1");
    const mid = wire(page, null, "", null, "");
    ((mid.a = J("j1")), (mid.b = J("j2")));
    for (const e of [k[1], k[2]]) wire(page, e, "1", null, "").b = J("j2");
    const h = buildHarness(doc);
    expect(h.wires).toHaveLength(3); // K1→S1 (two drawn parts), K2→S1, K3→S1
    expect(h.wires.every((w) => [w.a, w.b].some((e) => e.address === "splice S1"))).toBe(true);
    expect(h.terminations.find((t) => t.what === "Splice")?.count).toBe(1);
  });
});

describe("stubs", () => {
  it("a wire to a “Not connected” mark is not cut", () => {
    const { doc, page } = mkDoc();
    const nc = twoPin("nc", { name: "Not connected (south)" });
    const k = [1, 2].map((i) => add(doc, page, dev, `K${i}`));
    const mark = add(doc, page, nc, "");
    delete mark.info.label;
    wire(page, k[0], "1", k[1], "1", { label: "101" });
    wire(page, k[0], "2", mark, "1");
    const h = buildHarness(doc);
    expect(h.wires.map((w) => w.number)).toEqual(["101"]);
    expect(h.missingNumber).toBe(0);
  });
});

describe("the pack", () => {
  const build = () => {
    const { doc, page } = mkDoc();
    const k = add(doc, page, dev, "K1"), f = add(doc, page, dev, "F1", { termination: "Fork lug M4" });
    const s = add(doc, page, socket, "C1", { manufacturer_reference: "JST 2P" }), p = add(doc, page, plug, "C1-M");
    setMate(doc, p.id, s.id, "male");
    wire(page, k, "1", s, "1", { label: "A1", insulation: "BK", section: "0.5 mm²", length: "500 mm" });
    wire(page, k, "2", s, "2", { label: "A2", insulation: "BK", section: "0.5 mm²", length: "0.7 m" });
    wire(page, k, "1", f, "1", { label: "A3", insulation: "BK", section: "0.5 mm²" });
    doc.cables = [{ id: "c", tag: "W1", type: "LiYCY 2x0.25", cores: [{ name: "1" }, { name: "2" }], section: "0.25 mm²", length: "4" }];
    wire(page, f, "2", p, "1", { label: "S1", cable: "W1", core: "1" });
    return doc;
  };

  it("cut list, terminations, connectors and what is missing", () => {
    const h = buildHarness(build());
    expect(h.cut).toHaveLength(1);
    expect(h.cut[0]).toMatchObject({ color: "BK", count: 3, total: 1.2, missing: 1 });
    expect(h.cut[0].wires.map((w) => w.length)).toEqual([0.7, 0.5, null]);
    // a cable core takes the cable's length and is not in the cut list
    expect(h.wires.find((w) => w.number === "S1")).toMatchObject({ length: 4, lengthFrom: "cable" });
    expect(h.missingLength).toBe(1);
    expect(Object.fromEntries(h.terminations.map((t) => [t.what, t.count]))).toEqual({
      "Crimp contact (socket) 0.5 mm²": 2,
      "Crimp contact (pin) 0.25 mm²": 1,
      "Ferrule 0.5 mm²": 3,
      "Fork lug M4": 2,
    });
    const c1 = h.connectors.find((c) => c.ref === "C1")!;
    expect(c1).toMatchObject({ mate: "C1-M", partNumber: "JST 2P" });
    expect(c1.rows.map((r) => [r.pin, r.signal, r.wire, r.to])).toEqual([["1", "", "A1", "K1:1"], ["2", "CAN_H", "A2", "K1:2"]]);
    // two wires under K1:1
    expect(h.wires.find((w) => w.number === "A3")!.a.sharedWith).toBe(1);
    expect(harnessGaps(h)).toEqual(["1 of 4 wires and cables have no length — the totals do not include them"]);
  });

  it("the parts list gives the contact", () => {
    const part = { id: "p", partNumber: "JST-2P", aliases: [], termination: "SXH-001T-P0.6", status: "APPROVED" } as unknown as Part;
    const h = buildHarness(build(), { parts: partIndex([part]) });
    expect(h.terminations.find((t) => t.what === "SXH-001T-P0.6")?.count).toBe(2);
  });

  it("a connector drawn pole by pole is one table", () => {
    const { doc, page } = mkDoc();
    const pole = twoPin("pole", { name: "Connector pin 1-pole", category: "Connectors and plugs", linkType: "terminal" });
    const k = add(doc, page, dev, "K1");
    const [a, b] = ["1", "2"].map((i) => add(doc, page, pole, `C3:${i}`));
    wire(page, k, "1", a, "1", { label: "11" });
    wire(page, a, "2", k, "2", { label: "12" });
    wire(page, k, "2", b, "1", { label: "13" });
    const h = buildHarness(doc);
    expect(h.connectors.map((c) => c.ref)).toEqual(["C3"]);
    expect(h.connectors[0].rows.map((r) => [r.pin, r.side, r.wire])).toEqual([["1", "1", "11"], ["1", "2", "12"], ["2", "1", "13"], ["2", "2", ""]]);
  });

  it("writes an Excel workbook that states the gaps", () => {
    const h = buildHarness(build());
    const files = unzipSync(harnessXlsx(h, { title: "Demo" }, { spare: 10 }));
    const all = Object.entries(files).filter(([k]) => /worksheets\/sheet/.test(k)).map(([, v]) => strFromU8(v)).join("");
    expect(all).toContain("have no length");
    expect(all).toContain("With 10 % spare m");
    const total = harnessTables(h, { spare: 10 }).find((t) => t.id === "cut")!.rows[0];
    expect(total).toEqual(["BK", "0.5 mm²", "BK 0.5 mm² — total", "", 3, 1.2, 1.32, 1]);
  });
});
