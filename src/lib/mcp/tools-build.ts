/** MCP tools for the parts list and for bringing changes from one version line into another. */
import "server-only";
import { z } from "zod";
import { HttpError } from "../session";
import { loadVersion } from "../versioning";
import { createPart, listParts, mayReadParts, partsIndex, partsToAdd, partUsage, updatePart } from "../parts";
import { mergeInput, mergeSources, recordMerge } from "../merges";
import { applyMerge, defaultPick, planMerge, withNeeds, type MergeChange } from "@/core/merge";
import { applyPart, partLines } from "@/core/part-apply";
import { matchPart, partIndex, partKey, type Part } from "@/core/parts";
import { compactRefs } from "@/core/bom";
import { findComponents, findingCode } from "./doc";
import { assertCanEdit, editDrawing, guard, plural, readVersion, resolveVersion, tool, ToolError, version, via, vName, type Env, type Tool } from "./kit";

const http = async <T,>(f: () => Promise<T>): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    if (e instanceof HttpError) throw new ToolError(e.message);
    throw e;
  }
};
const partLine = (p: Part) => [p.id, p.partNumber, p.manufacturer || "-", p.name || "-", p.rating || "-", p.status.toLowerCase(), p.aliases.join("; ") || "-", p.supplier ? `${p.supplier}${p.supplierPartNumber ? ` ${p.supplierPartNumber}` : ""}` : "-", p.price !== null ? `${p.price} ${p.currency}` : "-", p.loadA !== null ? `${p.loadA} A` : "-", p.termination || "-"].join(" | ");
const PART_HEAD = "part_id | part number | manufacturer | name | rating | status | also written | supplier | price | load | termination";
const code = (c: MergeChange) => findingCode(c.mark).replace(/^f:/, "m:");

async function partBy(env: Env, ref: string): Promise<Part> {
  const list = await listParts(env.ctx.workspace.id);
  const p = list.find((x) => x.id === ref.trim()) ?? matchPart(partIndex(list), ref)?.part;
  if (!p) throw new ToolError(`No part "${ref}" in the parts list — search_parts`);
  return p;
}

export const BUILD_TOOLS: Tool[] = [
  tool({
    name: "search_parts",
    title: "Search the parts list",
    description: "The organization's parts list: one record per purchased part with its agreed part number, manufacturer, other spellings, supplier, price, load current and status. Without a query: everything. to_add: part numbers used in drawings that the list does not have yet, spellings grouped. used_in: where one part is used.",
    access: "read",
    area: "Parts list",
    annotations: { readOnlyHint: true },
    input: z.object({ query: z.string().max(200).optional(), status: z.enum(["draft", "approved", "obsolete"]).optional(), to_add: z.boolean().optional(), used_in: z.string().max(200).optional().describe("part_id or part number"), limit: z.number().int().min(1).max(500).optional() }),
    run: async (x, env) => {
      if (!mayReadParts(env.ctx)) throw new ToolError("The parts list is for members of the organization");
      if (x.used_in) {
        const p = await partBy(env, x.used_in);
        const u = await partUsage(env.ctx, p.id);
        return u.length ? `${p.partNumber} is used in ${plural(u.length, "project")}:\n${u.map((q) => `${q.project} v${q.label}: ${q.qty} × (written ${q.spellings.map((t) => `"${t}"`).join(", ")})`).join("\n")}` : `${p.partNumber} is not used in the newest version of any project`;
      }
      if (x.to_add) {
        const r = await partsToAdd(env.ctx);
        if (!r.groups.length) return `Every part number in ${plural(r.projects, "project")} is in the parts list`;
        return [`${plural(r.groups.length, "part")} in drawings but not in the parts list (${r.listed} BOM lines are covered already):`, "part number | manufacturer | name | rating | also written | used in", ...r.groups.slice(0, x.limit ?? 100).map((g) => [g.partNumber, g.manufacturers.length > 1 ? `${g.manufacturers.join(" or ")} (which?)` : g.manufacturer || "-", g.name || "-", g.rating || "-", g.aliases.join("; ") || "-", g.uses.map((u) => `${u.project} ×${u.qty}`).join(", ")].join(" | "))].join("\n");
      }
      const q = (x.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const key = partKey(x.query);
      const list = (await listParts(env.ctx.workspace.id)).filter((p) => (!x.status || p.status === x.status.toUpperCase()) && (!q.length || [p.partNumber, ...p.aliases].some((t) => key && partKey(t).includes(key)) || q.every((t) => [p.partNumber, p.manufacturer, p.name, p.category, p.rating, p.supplier, ...p.aliases].join(" ").toLowerCase().includes(t))));
      if (!list.length) return x.query ? `Nothing in the parts list for "${x.query}"` : "The parts list is empty — to_add shows what drawings use, save_part adds a part";
      return [`${plural(list.length, "part")}`, PART_HEAD, ...list.slice(0, x.limit ?? 100).map(partLine), ...(list.length > (x.limit ?? 100) ? [`… ${list.length - (x.limit ?? 100)} more`] : [])].join("\n");
    },
  }),
  tool({
    name: "save_part",
    title: "Add or change a part",
    description: "Add a part to the parts list, or change one (part = part_id or part number). New parts are drafts; approving is for library approvers. Facts (manufacturer, price, load current) only from the user, a datasheet or the drawings — ask when drawings disagree.",
    access: "edit",
    area: "Parts list",
    input: z.object({
      part: z.string().max(200).optional().describe("Change this part (part_id or part number); leave out to add one"),
      part_number: z.string().max(200).optional(),
      manufacturer: z.string().max(200).optional(),
      name: z.string().max(300).optional(),
      category: z.string().max(120).optional(),
      rating: z.string().max(300).optional(),
      supplier: z.string().max(200).optional(),
      supplier_part_number: z.string().max(200).optional(),
      unit: z.string().max(20).optional(),
      price: z.number().min(0).nullable().optional(),
      currency: z.string().max(8).optional(),
      load_current: z.number().min(0).nullable().optional().describe("Current it draws from its supply, in ampere"),
      termination: z.string().max(200).optional(),
      url: z.string().max(1000).optional().describe("Datasheet or product page"),
      notes: z.string().max(4000).optional(),
      aliases: z.array(z.string().min(1).max(200)).max(50).optional().describe("Other spellings and order numbers (replaces the list)"),
      status: z.enum(["draft", "approved", "obsolete"]).optional().describe("approved / obsolete: only with a library approver's token, when the user decides it"),
    }),
    run: async (x, env) => {
      assertCanEdit(env, "change the parts list");
      const b = { ...(x.part_number !== undefined ? { partNumber: x.part_number } : {}), ...Object.fromEntries((["manufacturer", "name", "category", "rating", "supplier", "unit", "price", "currency", "termination", "url", "notes", "aliases"] as const).filter((k) => x[k] !== undefined).map((k) => [k, x[k]])), ...(x.supplier_part_number !== undefined ? { supplierPartNumber: x.supplier_part_number } : {}), ...(x.load_current !== undefined ? { loadA: x.load_current } : {}), ...(x.status ? { status: x.status.toUpperCase() as Part["status"] } : {}) };
      return http(async () => {
        if (x.part) {
          const p = await updatePart(env.ctx, (await partBy(env, x.part)).id, b, { via: via(env) });
          return `Changed\n${PART_HEAD}\n${partLine(p)}`;
        }
        if (!x.part_number?.trim()) throw new ToolError("Give part_number (or part, to change one)");
        const { PartBody } = await import("../parts");
        const p = await createPart(env.ctx, PartBody.parse(b), { via: via(env) });
        return `Added\n${PART_HEAD}\n${partLine(p)}`;
      });
    },
  }),
  tool({
    name: "match_parts",
    title: "Write parts the agreed way",
    description: "Compare the part numbers of a drawing with the parts list. Default (or dry_run): the list of what is written differently, what is not in the list and what is fine. apply: write the agreed number, manufacturer and supplier on components — \"exact\" = only spellings the list knows, \"all\" = also texts that contain a known number, or a list of references. part: give these components this part.",
    access: "edit",
    area: "Parts list",
    input: z.object({ version, apply: z.union([z.enum(["exact", "all"]), z.array(z.string()).min(1).max(1000)]).optional(), part: z.string().max(200).optional().describe("With apply = references: the part to give them (part_id or part number)"), dry_run: z.boolean().optional() }),
    run: async (x, env) => {
      const index = await partsIndex(env.ctx.workspace.id);
      if (!x.apply || x.dry_run) {
        const { a, doc } = await readVersion(env, x.version);
        const lines = partLines(doc, index);
        const row = (l: (typeof lines)[number]) => `${compactRefs(l.refs)}: "${l.text}"${l.manufacturer ? ` (${l.manufacturer})` : ""}`;
        const fix = lines.filter((l) => l.part && !l.ok), none = lines.filter((l) => !l.part);
        return [vName(a), `${fix.length} to write the agreed way, ${none.length} not in the parts list, ${lines.length - fix.length - none.length} fine`, ...fix.map((l) => `${l.how === "exact" ? "exact" : "similar (check)"} | ${row(l)} → ${l.part!.partNumber} (${l.part!.manufacturer || "no manufacturer"}, ${l.part!.status.toLowerCase()})`), ...none.map((l) => `not listed | ${row(l)} — ${l.name}`)].join("\n");
      }
      const given = x.part ? await partBy(env, x.part) : null;
      return editDrawing(env, x.version, "match_parts", (d) => {
        const refs = Array.isArray(x.apply) ? x.apply : null;
        if (given) {
          if (!refs) throw new ToolError("With part, list the components in apply");
          const ids = refs.flatMap((r) => guard(() => findComponents(d, r)).slice(0, 1).map((q) => q.e.id));
          return `Gave ${plural(applyPart(d, ids, given), "component")} the part ${given.partNumber}: ${refs.join(", ")}`;
        }
        const ids = refs ? new Set(refs.flatMap((r) => guard(() => findComponents(d, r)).map((q) => q.e.id))) : null;
        const lines = partLines(d, index).filter((l) => l.part && !l.ok && (ids ? l.ids.some((i) => ids.has(i)) : x.apply === "all" || l.how === "exact"));
        let n = 0;
        for (const l of lines) n += applyPart(d, ids ? l.ids.filter((i) => ids.has(i)) : l.ids, l.part!);
        return n ? `Wrote ${plural(n, "component")} the agreed way:\n${lines.map((l) => `${compactRefs(l.refs)}: "${l.text}" → ${l.part!.partNumber}`).join("\n")}` : "Nothing to change";
      });
    },
  }),
  tool({
    name: "merge_changes",
    title: "Bring changes from another version line",
    description: "Take changes made in one version line into another: main line → customer variant (or back). version = the working draft that receives them (e.g. ROBOT@2-ACME.2), from = the version they come from. Without take: the list — clean (only the source changed it), data (redrawn here under the same reference, only its data is taken), conflict (needs a decision; taking it means the source's), missing (not in this version), skipped earlier. take: \"safe\" = every clean and data change except pure layout, or a list of codes (m:…); what a change needs comes along. Show the user the conflicts and let them decide; never take conflicts on your own. Without from: the versions changes can come from.",
    access: "edit",
    area: "History & workflow",
    input: z.object({ version, from: z.string().optional(), take: z.union([z.literal("safe"), z.array(z.string()).min(1).max(5000)]).optional(), layout: z.boolean().optional().describe("Also list pure layout changes (position, routing, looks)") }),
    run: async (x, env) =>
      http(async () => {
        const id = await resolveVersion(env.ctx, x.version);
        const a = await loadVersion(env.ctx, id, { withDoc: false });
        if (!x.from) {
          const s = await mergeSources(a);
          return [`Versions ${vName(a)} can take changes from:`, ...s.sources.map((v) => `v${v.label} | ${v.status.toLowerCase().replace(/_/g, " ")} | ${v.line} | ${v.summary}${v.merged ? " | merged before" : ""}${v.suggested ? " | newest of the main line" : ""}`), ...(s.sources.length ? [] : ["none — nothing in another line builds on the same version"]), ...(s.history.length ? ["", "Earlier merges:", ...s.history.map((h) => `from v${h.from}: ${h.applied} taken, ${h.skipped} left out (${h.by}, ${h.at.slice(0, 10)})`)] : [])].join("\n");
        }
        const input = await mergeInput(env.ctx, a, await resolveVersion(env.ctx, x.from));
        if (!x.take) {
          const { doc } = await readVersion(env, id);
          const plan = planMerge(input.bases, input.theirs, doc, { skipped: input.skipped });
          const list = plan.changes.filter((c) => x.layout || !c.layout);
          const n = (s: string) => list.filter((c) => c.state === s).length;
          const line = (c: MergeChange) => `${code(c)} | ${c.state} | ${c.page} | ${c.kind} ${c.label}${c.details.length ? ` | ${c.details.slice(0, 6).join("; ")}` : ""}${c.note ? ` | ${c.note}` : ""}${c.needs.length ? ` | brings ${plural(c.needs.length, "other change")}` : ""}`;
          const rank = ["conflict", "clean", "data", "skipped", "missing"];
          const shown = [...list].sort((p, q) => rank.indexOf(p.state) - rank.indexOf(q.state));
          return [`Changes of v${input.from.label} since v${input.base.label}, for ${vName(a)}: ${n("clean")} clean, ${n("data")} data only, ${n("conflict")} to decide, ${n("missing")} for things that are not in this version, ${n("skipped")} left out before; ${plan.applied} are here already${x.layout ? "" : `; ${plan.changes.filter((c) => c.layout).length} pure layout changes not listed`}`, "code | state | sheet | change", ...shown.slice(0, 500).map(line), ...(shown.length > 500 ? [`… ${shown.length - 500} more`] : [])].join("\n");
        }
        let taken = 0;
        let skipped: string[] = [];
        const out = await editDrawing(env, id, "merge_changes", (d) => {
          const plan = planMerge(input.bases, input.theirs, d, { skipped: input.skipped });
          let keys: string[];
          if (x.take === "safe") keys = defaultPick(plan);
          else {
            const by = new Map(plan.changes.map((c) => [code(c), c]));
            const bad = (x.take as string[]).filter((t) => !by.has(t.trim()));
            if (bad.length) throw new ToolError(`Not among the changes: ${bad.join(", ")} — list them again without take`);
            const gone = (x.take as string[]).map((t) => by.get(t.trim())!).filter((c) => c.state === "missing");
            if (gone.length) throw new ToolError(`These are not in this version and cannot be taken: ${gone.map((c) => c.label).join(", ")}`);
            keys = (x.take as string[]).map((t) => by.get(t.trim())!.key);
          }
          if (!keys.length) return "Nothing to take";
          const all = withNeeds(plan, keys);
          const r = applyMerge(d, input.theirs, plan, keys);
          taken = r.applied;
          // only an explicit choice says the rest was left out on purpose
          skipped = x.take === "safe" ? [] : plan.changes.filter((c) => !all.has(c.key) && !c.layout && (c.state === "clean" || c.state === "data" || c.state === "conflict")).map((c) => c.mark);
          return `Took ${plural(r.applied, "change")} from v${input.from.label}${all.size > keys.length ? ` (${all.size - keys.length} came along because others need them)` : ""}${r.notes.length ? `\n${r.notes.join("\n")}` : ""}`;
        });
        if (taken) await recordMerge(env.ctx, a, { fromVersionId: input.from.id, fromHash: input.from.hash, applied: taken, skipped }, { via: via(env) });
        return `${out}${taken ? "\nRun check_drawing, look at the sheets that changed (render_page), then commit_changes." : ""}`;
      }),
  }),
];
