import { describe, expect, it } from "vitest";
import { groupUses, matchPart, partIndex, partKey, partKeys, type Part, type PartUse } from "../parts";
import { buildBom, bomCost, bomToCsv } from "../bom";
import { releaseChecklist, checklistBlockers, checklistWarnings } from "../checklist";
import { DEFAULT_RELEASE_CHECKS, parseReleaseChecks } from "../release-checks";
import { findingKey, runChecks, splitAccepted, type AcceptedFinding } from "../findings";
import { addWire, newElement } from "../ops";
import { toScene } from "../geometry";
import { mkDef, mkDoc, twoPin } from "./helpers";

const part = (p: Partial<Part> & { partNumber: string }): Part => ({ id: p.partNumber, manufacturer: "", name: "", category: "", rating: "", supplier: "", supplierPartNumber: "", unit: "pcs", price: null, currency: "", loadA: null, termination: "", url: "", notes: "", aliases: [], status: "APPROVED", ...p });
const relay = part({ partNumber: "2966171", manufacturer: "Phoenix Contact", name: "Relay module 24 V, 1 CO", aliases: ["PLC-RSC-24DC/21"], price: 9.5, currency: "EUR", supplierPartNumber: "RS 123" });

describe("part numbers", () => {
  it("one relay however it is written", () => {
    const ix = partIndex([relay, part({ partNumber: "2966172" })]);
    expect(partKey("PLC-RSC- 24DC/21")).toBe("PLCRSC24DC21");
    for (const t of ["2966171", "2966 171", "PLC-RSC- 24DC/21", "plc-rsc-24dc/21"]) expect(matchPart(ix, t), t).toMatchObject({ part: { id: "2966171" }, how: "exact" });
    expect(matchPart(ix, "PLC-RSC-24DC/21 (2966171)")).toMatchObject({ part: { id: "2966171" }, how: "similar" });
    expect(matchPart(ix, "3037151 ST 4 RD")).toBeNull();
    // two different parts in one text: nobody can tell
    expect(matchPart(ix, "2966171 2966172")).toBeNull();
    expect(matchPart(ix, "")).toBeNull();
  });
  it("short generic words are not part numbers of their own", () => {
    expect(partKeys("GX12 2 pin")).toEqual(["GX122PIN"]);
    expect(partKeys("3037180 (ST 4 BK)")).toEqual(["3037180ST4BK", "3037180"]);
  });
  it("groups the spellings found in drawings", () => {
    const u = (partNumber: string, manufacturer: string, project: string, qty = 1): PartUse => ({ partNumber, manufacturer, name: "Relay", rating: "", supplier: "", project, qty });
    const g = groupUses([u("2966171", "Phoenix Contact", "GT-XP", 7), u("PLC-RSC-24DC/21", "Phoenix Contact", "GTX", 2), u("PLC-RSC-24DC/21 (2966171)", "Phoenix Contact", "Stacker", 2), u("CM3-SP16MDRF", "CIMON", "GT-XP"), u("CM3-SP16MDRF", "JK Fenner", "OMNI")]);
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({ qty: 11, uses: [{ project: "GT-XP", qty: 7 }, { project: "GTX", qty: 2 }, { project: "Stacker", qty: 2 }] });
    expect([g[0].partNumber, ...g[0].aliases].sort()).toEqual(["2966171", "PLC-RSC-24DC/21", "PLC-RSC-24DC/21 (2966171)"]);
    expect(g[1].manufacturers).toEqual(["CIMON", "JK Fenner"]);
  });
});

function drawing() {
  const { doc, page } = mkDoc();
  const def = twoPin("r", { name: "Relay" });
  const [a, b, c] = ["K1", "K2", "K3"].map((label, i) => {
    const e = newElement(doc, page, def, { x: 105 + i * 100, y: 105 });
    e.info = { label, manufacturer_reference: ["2966171", "PLC-RSC-24DC/21 (2966171)", ""][i] };
    return e;
  });
  const at = (e: typeof a, p: string) => toScene(e, def.pins.find((q) => q.id === p)!);
  const w = (x: typeof a, y: typeof a, extra: object) => addWire(page, { k: "pin", el: x.id, pin: "2", p: at(x, "2") }, { k: "pin", el: y.id, pin: "1", p: at(y, "1") }, [at(x, "2"), at(y, "1")], extra)!;
  w(a, b, { label: "1", section: "0.5 mm²" });
  w(b, c, {});
  return { doc, page, a, b, c };
}

describe("BOM with the parts list", () => {
  it("one line per part, agreed names, prices", () => {
    const { doc } = drawing();
    expect(buildBom(doc).rows).toHaveLength(3);
    const bom = buildBom(doc, { parts: partIndex([relay]) });
    expect(bom.rows).toHaveLength(2);
    expect(bom.rows[0]).toMatchObject({ qty: 2, refs: ["K1", "K2"], partNumber: "2966171", manufacturer: "Phoenix Contact", name: "Relay module 24 V, 1 CO", part: { status: "APPROVED" } });
    expect(bomCost(bom)).toEqual({ totals: [{ currency: "EUR", amount: 19 }], unpriced: 1 });
    expect(bomToCsv(bom).split("\r\n")[0]).toMatch(/Supplier part no\.,Unit price,Total,Currency$/);
    expect(bom.unlisted).toBe(0);
  });
});

describe("release checklist", () => {
  it("counts what is missing and blocks only what an admin set to block", () => {
    const { doc } = drawing();
    const c = releaseChecklist(doc, { ...DEFAULT_RELEASE_CHECKS, partNumbers: "block", approvedParts: "warn", wireLengths: "warn" }, { parts: partIndex([{ ...relay, status: "DRAFT" }]) });
    const by = Object.fromEntries(c.items.map((i) => [i.id, i]));
    expect(by.partNumbers).toMatchObject({ ok: false, count: 1, total: 2, text: "1 of 2 BOM lines without a part number" });
    expect(by.approvedParts).toMatchObject({ count: 1, examples: ["2966171 (draft)"] });
    expect(by.wireNumbers).toMatchObject({ count: 1, total: 2 });
    expect(by.wireSizes).toMatchObject({ count: 1 });
    expect(by.wireLengths).toMatchObject({ count: 2 });
    expect(by.warnings).toBeUndefined();
    expect(checklistBlockers(c).map((i) => i.id)).toEqual(["partNumbers"]);
    expect(checklistWarnings(c).map((i) => i.id)).toEqual(["approvedParts", "wireNumbers", "wireSizes", "wireLengths"]);
  });
  it("reads stored settings safely", () => {
    expect(parseReleaseChecks({ errors: "block", partNumbers: "nonsense", other: "block" })).toEqual({ ...DEFAULT_RELEASE_CHECKS, errors: "block" });
    expect(parseReleaseChecks(null)).toEqual(DEFAULT_RELEASE_CHECKS);
  });
});

describe("accepted findings", () => {
  const accept = (key: string) => ({ key }) as AcceptedFinding;
  const breaker = mkDef("fuse", [{ id: "1", x: 0, y: -20, orient: "n" }, { id: "2", x: 0, y: 20, orient: "s" }], { name: "Fuse", prefix: "F" });
  const setup = () => {
    const { doc, page } = mkDoc();
    const f = newElement(doc, page, breaker, { x: 105, y: 105 }), k = newElement(doc, page, twoPin("r", { name: "Relay" }), { x: 305, y: 105 });
    ((f.info = { label: "F1", rating: "40 A" }), (k.info = { label: "K1" }));
    const at = (e: typeof f, y: number) => ({ x: e.x, y: e.y + y });
    const w = addWire(page, { k: "pin", el: f.id, pin: "2", p: at(f, 20) }, { k: "pin", el: k.id, pin: "1", p: at(k, -20) }, [at(f, 20), at(k, -20)], { label: "1", section: "2.5 mm²" })!;
    return { doc, page, f, k, w };
  };
  const over = (doc: Parameters<typeof runChecks>[0]) => runChecks(doc).find((x) => x.code === "erc.overcurrent")!;

  it("stay accepted when things are renamed or moved, not when the fact changes", () => {
    const { doc, f, w } = setup();
    const key = over(doc).key;
    ((f.info.label = "F7"), (w.label = "B012"), (f.x += 50));
    expect(over(doc).key).toBe(key);
    expect(splitAccepted(runChecks(doc), [accept(key)]).open.some((x) => x.code === "erc.overcurrent")).toBe(false);
    f.info.rating = "63 A";
    expect(over(doc).key).not.toBe(key);
    ((f.info.rating = "40 A"), (w.section = "1.5 mm²"));
    expect(over(doc).key).not.toBe(key);
  });
  it("are left out of the checklist and listed there", () => {
    const { doc } = setup();
    const f = over(doc);
    expect(releaseChecklist(doc, DEFAULT_RELEASE_CHECKS).items.find((i) => i.id === "errors")!.count).toBe(1);
    const c = releaseChecklist(doc, DEFAULT_RELEASE_CHECKS, { accepted: [accept(f.key), accept("something|old|")] });
    expect(c.items.find((i) => i.id === "errors")).toMatchObject({ ok: true, count: 0 });
    expect(c.accepted.map((a) => a.key)).toEqual([f.key]);
  });
  it("key does not depend on the order of ids", () => {
    expect(findingKey({ code: "x", ids: ["b", "a"], message: "m" })).toBe(findingKey({ code: "x", ids: ["a", "b", "a"], message: "other" }));
    expect(findingKey({ code: "x", ids: [], message: "Cable W1" })).not.toBe(findingKey({ code: "x", ids: [], message: "Cable W2" }));
  });
});
