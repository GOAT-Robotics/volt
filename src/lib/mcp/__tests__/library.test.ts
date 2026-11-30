import { describe, expect, it } from "vitest";
import { parseElmt, serializeElmt } from "@/core/qet/elmt";
import { fixtureDef, mkDef } from "@/core/__tests__/helpers";
import type { ElementDef } from "@/core/model";
import { blockDiff, checksText, symbolChecks, symbolDiff, symbolText } from "../library";

const relay = (): ElementDef => {
  const d = mkDef(
    "relay",
    [
      { id: "a", x: 0, y: -20, orient: "n", number: "A1", name: "A1" },
      { id: "b", x: 0, y: 20, orient: "s", number: "A2", name: "A2" },
    ],
    { name: "Relay coil", prefix: "K" },
  );
  d.names = { en: "Relay coil" };
  d.prims = [
    { t: "rect", x: -10, y: -10, w: 20, h: 20 } as never,
    { t: "line", x1: 0, y1: -20, x2: 0, y2: -10 } as never,
    { t: "line", x1: 0, y1: 10, x2: 0, y2: 20 } as never,
  ];
  return d;
};
const rec = { name: "Relay coil", category: "Relays", prefix: "K", description: "", meta: {} };

describe("MCP: library review", () => {
  it("lists pins with their side", () => {
    const t = symbolText(relay());
    expect(t).toContain("Pins (2)");
    expect(t).toMatch(/A1 \| A1 \| 0, -20 \| top/);
    expect(t).toMatch(/A2 \| A2 \| 0, 20 \| bottom/);
  });

  it("flags what a reviewer would send back", () => {
    const d = relay();
    d.pins[1] = { ...d.pins[1], number: "A1", x: 3, y: 20 };
    const issues = symbolChecks(d, { ...rec, prefix: "", category: "", meta: { partNumber: "G2R-1" } });
    const text = checksText(issues);
    expect(text).toMatch(/ERROR .*A1.*used 2 times/);
    expect(text).toMatch(/off the 10-unit grid/);
    expect(text).toMatch(/No reference prefix/);
    expect(text).toMatch(/No category/);
    expect(text).toMatch(/part number without a manufacturer/);
  });

  it("a clean symbol record has no prefix, category or part-data findings", () => {
    const text = checksText(symbolChecks(relay(), { ...rec, meta: { partNumber: "G2R-1", manufacturer: "Omron" } }));
    expect(text).not.toMatch(/prefix|category|manufacturer|grid/);
  });

  it("says what changed between two revisions", () => {
    const a = relay(), b = relay();
    b.pins[0] = { ...b.pins[0], number: "13" };
    b.pins[1] = { ...b.pins[1], y: 30 };
    b.pins.push({ ...b.pins[0], id: "c", number: "14", name: "14", x: 10, y: 0, orient: "e" });
    b.prims.push({ t: "line", x1: 0, y1: 0, x2: 10, y2: 0 } as never);
    const d = symbolDiff(a, b).join("\n");
    expect(d).toMatch(/pin 13: number A1 → 13/);
    expect(d).toMatch(/pin A2: moved 0, 20 → 0, 30/);
    expect(d).toMatch(/pins added: 14 \(right at 10, 0\)/);
    expect(d).toMatch(/drawing: 1 shape new or changed, 0 removed/);
    expect(symbolDiff(a, relay())).toEqual([]);
    const gone = relay();
    gone.pins.pop();
    expect(symbolDiff(a, gone).join("\n")).toMatch(/pins removed: A2/);
  });

  it("pin renumbering survives the element file round trip", () => {
    // an .elmt keeps one identifier per pin when number and name are the same, so compare number || name
    const ident = (d: ElementDef) => d.pins.map((p) => p.number || p.name);
    const def = fixtureDef("bobine3.elmt");
    expect(def.pins.length).toBeGreaterThan(1);
    const others = ident(def).slice(2);
    def.pins[0].number = "A1";
    def.pins[1].number = "A2";
    const back = parseElmt(serializeElmt(def), { id: def.id });
    expect(ident(back)).toEqual(["A1", "A2", ...others]);
    expect(back.prims.length).toBe(def.prims.length);
    // a number next to a different name is kept as both
    back.pins[0].name = "coil +";
    back.pins[0].number = "A1";
    const again = parseElmt(serializeElmt(back), { id: def.id });
    expect([again.pins[0].number, again.pins[0].name]).toEqual(["A1", "coil +"]);
  });

  it("compares blocks by contents and ports", () => {
    const base = { defs: {}, elements: [], wires: [], junctions: [], texts: [], ports: [{ name: "L", x: 0, y: 0 }], bbox: { x: 0, y: 0, w: 10, h: 10 } };
    expect(blockDiff(base, { ...base, ports: [{ name: "N", x: 0, y: 0 }] }).join("\n")).toMatch(/ports added: N[\s\S]*ports removed: L/);
    expect(blockDiff(base, base)).toEqual([]);
  });
});
