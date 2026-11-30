/**
 * Reading a library component for an AI assistant: its pins and data as text, the checks a
 * reviewer runs before approving it, and what changed between two revisions. No server
 * dependencies (unit tested).
 */
import type { BlockContent, ElementDef, PinDef } from "@/core/model";
import { validateDef, type Issue } from "../library/elmt-tools";

const SIDE: Record<string, string> = { n: "top", s: "bottom", e: "right", w: "left" };
const GRID = 10;
const n1 = (v: number) => String(Math.round(v * 10) / 10);
const pinName = (p: PinDef) => p.number || p.name || "?";
const onGrid = (v: number) => Math.abs(v / GRID - Math.round(v / GRID)) < 0.001;
/** the info fields Volt shows on a placed component and in the bill of materials */
const DATA_LABELS: [string, string][] = [
  ["manufacturer", "manufacturer"],
  ["manufacturer_reference", "part number"],
  ["designation", "designation"],
  ["description", "description"],
  ["supplier", "supplier"],
  ["comment", "comment"],
];

/** pins as a table, and the symbol's size and type */
export function symbolText(def: ElementDef): string {
  const drawing = def.prims.filter((p) => p.t !== "text" && p.t !== "dyntext").length;
  const lines = [`Symbol: ${n1(def.width)} × ${n1(def.height)} units, ${drawing} shape${drawing === 1 ? "" : "s"}, type ${def.linkType || "simple"}${def.kind?.type ? ` (${def.kind.type})` : ""}`];
  const data = DATA_LABELS.filter(([k]) => def.info[k]?.trim()).map(([k, l]) => `${l} ${def.info[k].trim()}`);
  if (data.length) lines.push(`Defaults in the symbol: ${data.join("; ")}`);
  if (!def.pins.length) lines.push("Pins: none");
  else {
    lines.push(`Pins (${def.pins.length}): number | name | x, y | side | class`);
    for (const p of def.pins) lines.push(`  ${p.number || "-"} | ${p.name || "-"} | ${n1(p.x)}, ${n1(p.y)} | ${SIDE[p.orient] ?? p.orient} | ${p.cls ? `${p.cls}${p.volts ? ` ${p.volts} V` : ""}` : "-"}`);
  }
  return lines.join("\n");
}

export function blockText(c: BlockContent): string {
  const refs = (c.elements ?? []).map((e) => e.info?.label).filter(Boolean);
  const lines = [`Block: ${c.elements?.length ?? 0} components, ${c.wires?.length ?? 0} wires, ${Object.keys(c.defs ?? {}).length} symbols${c.bbox ? `, ${n1(c.bbox.w)} × ${n1(c.bbox.h)} units` : ""}`];
  if (refs.length) lines.push(`Components: ${refs.slice(0, 60).join(", ")}${refs.length > 60 ? " …" : ""}`);
  lines.push(c.ports?.length ? `Ports (${c.ports.length}): ${c.ports.map((p) => p.name).join(", ")}` : "Ports: none");
  return lines.join("\n");
}

export type RecordFields = { name: string; category: string; prefix: string; description: string; meta: Record<string, string> };

/**
 * What a reviewer checks before approving a symbol for the whole organization: the symbol
 * editor's own validation (errors block a good symbol), pins on the grid so wires meet them, and
 * the library record (prefix, category, part data).
 */
export function symbolChecks(def: ElementDef, rec?: RecordFields): Issue[] {
  const out: Issue[] = validateDef(def);
  const off = def.pins.filter((p) => !onGrid(p.x) || !onGrid(p.y));
  if (off.length) out.push({ level: "warning", message: `${off.length === 1 ? "Pin" : "Pins"} ${off.map(pinName).slice(0, 12).join(", ")}${off.length > 12 ? " …" : ""} ${off.length === 1 ? "is" : "are"} off the ${GRID}-unit grid — wires will not meet ${off.length === 1 ? "it" : "them"} cleanly.` });
  // pins on one side closer than a grid step: their wires would overlap
  const bySide = new Map<string, PinDef[]>();
  for (const p of def.pins) bySide.set(p.orient, [...(bySide.get(p.orient) ?? []), p]);
  for (const [side, pins] of bySide) {
    const along = (p: PinDef) => (side === "n" || side === "s" ? p.x : p.y);
    const sorted = [...pins].sort((a, b) => along(a) - along(b));
    const tight = sorted.filter((p, i) => i > 0 && along(p) - along(sorted[i - 1]) > 0.01 && along(p) - along(sorted[i - 1]) < GRID - 0.01 && (side === "n" || side === "s" ? Math.abs(p.y - sorted[i - 1].y) : Math.abs(p.x - sorted[i - 1].x)) < 0.01);
    if (tight.length) out.push({ level: "warning", message: `Pins on the ${SIDE[side] ?? side} are closer than ${GRID} units (${tight.map(pinName).slice(0, 8).join(", ")}) — wires to them will sit on top of each other.` });
  }
  if (rec) {
    if (!rec.prefix.trim() && def.linkType !== "thumbnail" && !/report/.test(def.linkType)) out.push({ level: "warning", message: "No reference prefix (IEC 81346 letter such as K, Q, X) — placed components get no automatic reference." });
    if (!rec.category.trim()) out.push({ level: "warning", message: "No category — the component is hard to find in the library tree." });
    if (rec.name.trim().length < 3 || /\(copy\)$|^untitled|^new element/i.test(rec.name.trim())) out.push({ level: "warning", message: `The name “${rec.name}” does not say what the component is.` });
    const part = rec.meta.partNumber || def.info.manufacturer_reference;
    const maker = rec.meta.manufacturer || def.info.manufacturer;
    if (part && !maker) out.push({ level: "warning", message: "A part number without a manufacturer." });
  }
  return out;
}

export function checksText(issues: Issue[]): string {
  if (!issues.length) return "Checks: no problems found";
  const e = issues.filter((i) => i.level === "error"), w = issues.filter((i) => i.level !== "error");
  return [`Checks: ${e.length} error${e.length === 1 ? "" : "s"}, ${w.length} warning${w.length === 1 ? "" : "s"}`, ...e.map((i) => `  ERROR ${i.message}`), ...w.map((i) => `  warning ${i.message}`)].join("\n");
}

/** what changed from symbol `a` to symbol `b` (pins by id, else by number) */
export function symbolDiff(a: ElementDef, b: ElementDef): string[] {
  const out: string[] = [];
  if (a.name !== b.name) out.push(`name “${a.name}” → “${b.name}”`);
  if ((a.linkType || "simple") !== (b.linkType || "simple")) out.push(`type ${a.linkType || "simple"} → ${b.linkType || "simple"}`);
  if ((a.prefix || "") !== (b.prefix || "")) out.push(`prefix ${a.prefix || "(none)"} → ${b.prefix || "(none)"}`);
  if (Math.abs(a.width - b.width) > 0.01 || Math.abs(a.height - b.height) > 0.01) out.push(`size ${n1(a.width)} × ${n1(a.height)} → ${n1(b.width)} × ${n1(b.height)}`);
  const used = new Set<PinDef>();
  const match = (p: PinDef) => {
    const hit = a.pins.find((q) => !used.has(q) && q.id === p.id) ?? a.pins.find((q) => !used.has(q) && !!p.number && q.number === p.number) ?? a.pins.find((q) => !used.has(q) && !p.number && !!p.name && q.name === p.name);
    if (hit) used.add(hit);
    return hit;
  };
  const added: string[] = [];
  for (const p of b.pins) {
    const q = match(p);
    if (!q) {
      added.push(`${pinName(p)} (${SIDE[p.orient] ?? p.orient} at ${n1(p.x)}, ${n1(p.y)})`);
      continue;
    }
    const ch: string[] = [];
    if (q.number !== p.number) ch.push(`number ${q.number || "(none)"} → ${p.number || "(none)"}`);
    if (q.name !== p.name) ch.push(`name ${q.name || "(none)"} → ${p.name || "(none)"}`);
    if (Math.abs(q.x - p.x) > 0.01 || Math.abs(q.y - p.y) > 0.01) ch.push(`moved ${n1(q.x)}, ${n1(q.y)} → ${n1(p.x)}, ${n1(p.y)}`);
    if (q.orient !== p.orient) ch.push(`side ${SIDE[q.orient] ?? q.orient} → ${SIDE[p.orient] ?? p.orient}`);
    if ((q.cls ?? "") !== (p.cls ?? "") || (q.volts ?? 0) !== (p.volts ?? 0)) ch.push(`class ${q.cls ?? "(inferred)"}${q.volts ? ` ${q.volts} V` : ""} → ${p.cls ?? "(inferred)"}${p.volts ? ` ${p.volts} V` : ""}`);
    if (ch.length) out.push(`pin ${pinName(p)}: ${ch.join(", ")}`);
  }
  if (added.length) out.push(`pins added: ${added.join(", ")}`);
  const removed = a.pins.filter((q) => !used.has(q));
  if (removed.length) out.push(`pins removed: ${removed.map(pinName).join(", ")} — wires on them come loose when drawings update`);
  const key = (d: ElementDef) => d.prims.map((p) => JSON.stringify(p)).sort();
  const ka = key(a), kb = key(b);
  const sa = new Set(ka), sb = new Set(kb);
  const gone = ka.filter((k) => !sb.has(k)).length, fresh = kb.filter((k) => !sa.has(k)).length;
  if (gone || fresh) out.push(`drawing: ${fresh} shape${fresh === 1 ? "" : "s"} new or changed, ${gone} removed or changed (${a.prims.length} → ${b.prims.length})`);
  for (const k of new Set([...Object.keys(a.info), ...Object.keys(b.info)])) {
    if (k === "label") continue;
    const x = a.info[k] ?? "", y = b.info[k] ?? "";
    if (x !== y) out.push(`${k.replace(/_/g, " ")}: ${x || "(empty)"} → ${y || "(empty)"}`);
  }
  return out;
}

export function blockDiff(a: BlockContent, b: BlockContent): string[] {
  const out: string[] = [];
  const cnt = (label: string, x: number, y: number) => x !== y && out.push(`${label} ${x} → ${y}`);
  cnt("components", a.elements?.length ?? 0, b.elements?.length ?? 0);
  cnt("wires", a.wires?.length ?? 0, b.wires?.length ?? 0);
  const pa = new Set((a.ports ?? []).map((p) => p.name)), pb = new Set((b.ports ?? []).map((p) => p.name));
  const add = [...pb].filter((p) => !pa.has(p)), rem = [...pa].filter((p) => !pb.has(p));
  if (add.length) out.push(`ports added: ${add.join(", ")}`);
  if (rem.length) out.push(`ports removed: ${rem.join(", ")}`);
  if (!out.length && JSON.stringify(a) !== JSON.stringify(b)) out.push("contents changed (same component, wire and port counts)");
  return out;
}

export const statusText = (s: string) => s.toLowerCase().replace(/_/g, " ");
export const categoryText = (c: string) => c.split("/").map((s) => s.replace(/^\d+_/, "")).filter(Boolean).join(" › ");
