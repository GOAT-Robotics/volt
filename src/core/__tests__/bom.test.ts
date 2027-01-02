import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { newDoc } from "../doc";
import type { Doc, ElemInst, ElementDef } from "../model";
import { buildBom, bomToCsv, bomToXlsx, compactRefs } from "../bom";

const def = (id: string, over: Partial<ElementDef> = {}): ElementDef => ({
  id, uuid: id, name: id, names: { en: id }, width: 20, height: 20, hotspotX: 0, hotspotY: 0, linkType: "simple", prefix: "", category: "",
  prims: [], pins: [{ id: "p1", x: 0, y: 0, orient: "n" } as never], info: {}, kind: {}, meta: {}, ...over,
});
let n = 0;
const el = (defId: string, info: Record<string, string>, extra: Partial<ElemInst> = {}): ElemInst => ({ id: `e${n++}`, defId, x: 0, y: 0, rot: 0, mirror: false, info, texts: [], ...extra });

function project(): Doc {
  const d = newDoc("Test");
  d.defs.relay = def("relay", { names: { en: "Relay coil" }, linkType: "master" });
  d.defs.contact = def("contact", { linkType: "slave" });
  d.defs.mcb = def("mcb", { names: { en: "MCB" } });
  d.defs.jn = def("jn", { name: "volt_junction" });
  d.defs.logo = def("logo", { pins: [] });
  const p1 = d.pages[0];
  const p2 = { ...p1, id: "p2", order: 1, elements: [] as ElemInst[] };
  d.pages.push(p2);
  p1.elements.push(
    el("relay", { label: "K1", description: "Relay 24 V", manufacturer: "Finder", manufacturer_reference: "40.52.9.024" }),
    el("relay", { label: "K2", description: "Relay 24 V", manufacturer: "Finder", manufacturer_reference: "40.52.9.024" }),
    el("contact", { label: "K1" }),
    el("mcb", { label: "Q1", description: "MCB", rating: "C10" }),
    el("mcb", { label: "Q2", description: "MCB", rating: "C10", bom: "no" }),
    el("jn", {}),
    el("logo", {}),
  );
  p2.elements.push(
    el("relay", { label: "K3", manufacturer: "Finder", manufacturer_reference: "40.52.9.024", quantity: "2" }),
    el("mcb", { label: "Q1" }), // same Q1 on another sheet: one component
  );
  return d;
}

describe("bill of materials", () => {
  it("groups by part number, merges references and skips non-parts", () => {
    const bom = buildBom(project());
    expect(bom.rows).toHaveLength(2);
    const relay = bom.rows.find((r) => r.partNumber === "40.52.9.024")!;
    expect(relay.qty).toBe(4); // K1 + K2 + K3 (quantity 2)
    expect(relay.refs).toEqual(["K1", "K2", "K3"]);
    expect(relay.sheets).toEqual([1, 2]);
    const mcb = bom.rows.find((r) => r.rating === "C10")!;
    expect(mcb.qty).toBe(1);
    expect(mcb.sheets).toEqual([1, 2]);
    expect(bom.excluded).toBe(1);
    expect(bom.missingPart).toBe(1);
  });

  it("one line per component and page filter", () => {
    const d = project();
    expect(buildBom(d, { grouping: "component" }).rows.map((r) => r.refs[0])).toEqual(["K1", "K2", "K3", "Q1"]);
    expect(buildBom(d, { pages: [d.pages[1]] }).components).toBe(2);
  });

  it("compacts reference runs", () => {
    expect(compactRefs(["K1", "K2", "K3", "K5", "Q1", "Q2"])).toBe("K1–K3, K5, Q1, Q2");
  });

  it("writes CSV and a valid xlsx package", () => {
    const bom = buildBom(project());
    const csv = bomToCsv(bom);
    expect(csv.startsWith("﻿Item,Qty")).toBe(true);
    expect(csv).toContain("K1–K3");
    const files = unzipSync(bomToXlsx(bom, { title: "Test" }));
    expect(Object.keys(files)).toContain("xl/worksheets/sheet1.xml");
    expect(strFromU8(files["xl/worksheets/sheet1.xml"])).toContain("40.52.9.024");
  });

  it("does not count a drawn terminal again as a spare, and keeps the strip's part number", () => {
    const d = newDoc("T");
    d.defs.t = def("t", { names: { en: "Terminal, feed-through" }, linkType: "terminal", pins: [{ id: "1", x: 0, y: 0, orient: "n" }, { id: "2", x: 0, y: 9, orient: "s" }] as never });
    d.pages[0].elements.push(el("t", { label: "X1:1" }), el("t", { label: "X1:2" }));
    // both rows still carry the flag they were created with; only 3 is not drawn
    d.terminalStrips = [{ id: "s", tag: "X1", sep: ":", partNumber: "PT 16 N", rows: ["1", "2", "3"].map((num) => ({ num, spare: true })) }];
    const bom = buildBom(d);
    expect(bom.rows).toHaveLength(1);
    expect(bom.rows[0]).toMatchObject({ qty: 3, partNumber: "PT 16 N", refs: ["X1:1", "X1:2", "X1:3"] });
    // a page selection counts what is drawn there, without the spares
    d.pages.push({ ...d.pages[0], id: "p2", order: 1, elements: [] });
    expect(buildBom(d, { pages: [d.pages[0]] }).rows[0].qty).toBe(2);
  });

  it("an off-page arrow named like a terminal does not make the terminal drawn", () => {
    const d = newDoc("T");
    d.defs.a = def("a", { linkType: "next_report" });
    d.pages[0].elements.push(el("a", { label: "X1:1" }));
    d.terminalStrips = [{ id: "s", tag: "X1", sep: ":", rows: [{ num: "1", spare: true }] }];
    expect(buildBom(d).rows.map((r) => [r.qty, r.name])).toEqual([[1, "Terminal, feed-through (spare)"]]);
  });

  it("a connector drawn pin by pin is one part", () => {
    const d = newDoc("T");
    d.defs.c = def("c", { name: "Connector pin 1-pole", names: { en: "Connector pin 1-pole" }, category: "Connectors and plugs/Plug and socket", linkType: "terminal" });
    d.pages[0].elements.push(...["1", "2", "3"].map((k) => el("c", { label: `C3:${k}` })), el("c", { label: "C6:1" }));
    d.terminalStrips = [
      { id: "a", tag: "C3", sep: ":", partNumber: "GX20 14 pin W2W", rows: Array.from({ length: 14 }, (_, i) => ({ num: String(i + 1), spare: true })) },
      { id: "b", tag: "C6", sep: ":", rows: [{ num: "1" }] },
    ];
    // poles without a saved strip
    d.pages[0].elements.push(el("c", { label: "GX14-C1:1" }), el("c", { label: "GX14-C1:2" }));
    const bom = buildBom(d);
    expect(bom.rows.map((r) => [r.refs.join(), r.qty, r.partNumber, r.name])).toEqual([
      ["C3", 1, "GX20 14 pin W2W", "Connector, 14 poles"],
      ["C6", 1, "", "Connector, 1 pole"],
      ["GX14-C1", 1, "", "Connector, 2 poles"],
    ]);
  });

  it("leaves out Not connected marks", () => {
    const d = newDoc("T");
    d.defs.nc = def("nc", { name: "Not connected (south)", names: { en: "Not connected (south)" } });
    d.pages[0].elements.push(el("nc", {}));
    expect(buildBom(d).rows).toEqual([]);
  });
});
