/**
 * MCP tools for the component library itself: reading a component the way a reviewer does
 * (picture, pins, checks, what changed since the approved revision, where it is used), changing
 * its record, and its workflow — submit to the organization, approve, send back, withdraw,
 * deprecate — plus sharing, copies, documents and deleting. Every tool runs as the token's owner
 * with the same rules as Library in the web app (lib/library/access.ts, workflow.ts, update.ts).
 */
import "server-only";
import { z } from "zod";
import { db, J } from "../db";
import { can, HttpError } from "../session";
import { audit } from "../audit";
import { rateLimit } from "../ratelimit";
import { APPROVED_REV_KEY, REJECT_KEY, assertMember, isGuestCtx, loadElement, publicMeta, visibleWhere, type Access } from "../library/access";
import { libraryWorkflow } from "../library/workflow";
import { updateElement } from "../library/update";
import { deleteElement, duplicateElement, elementUsage, shareElement, sharingOf } from "../library/actions";
import { blockSvg, elementSvg } from "../library/preview";
import { DOC_KINDS, libraryDocs } from "../documents";
import { svgToPng } from "../og/raster";
import { parseElmt, serializeElmt } from "@/core/qet/elmt";
import { statusLabel } from "../voltfile/types";
import type { BlockContent } from "@/core/model";
import { blockDiff, blockText, categoryText, checksText, statusText, symbolChecks, symbolDiff, symbolText } from "./library";
import { assertCanEdit, plural, tool, ToolError, via, type Content, type Env, type Tool } from "./kit";

const libraryId = z.string().min(1).describe("library_id from search_library (or the component's exact name when only one has it)");
const day = (d: Date) => d.toISOString().slice(0, 10);
const kindWord = (k: string) => (k === "BLOCK" ? "block" : "component");

/** a library component the person may see: by id, else by its exact name when that is unambiguous */
async function find(env: Env, ref: string): Promise<Access> {
  assertMember(env.ctx);
  const s = ref.trim();
  const direct = await loadElement(env.ctx, s).catch(() => null);
  if (direct) return direct;
  const rows = await db.libraryElement.findMany({ where: { AND: [visibleWhere(env.ctx, { includeDeprecated: true }), { name: s }] }, select: { id: true, name: true, category: true }, take: 6 });
  if (rows.length === 1) return loadElement(env.ctx, rows[0].id);
  if (rows.length > 1) throw new ToolError(`${rows.length} library components are called "${s}": ${rows.map((r) => `${r.id} (${categoryText(r.category) || "no category"})`).join(", ")} — use the library_id`);
  throw new ToolError(`No library component "${s}" — use search_library`);
}

/** content and metadata of one revision, if the person may see it */
async function revisionOf(a: Access, want: number): Promise<{ revision: number; content: string; meta: string }> {
  if (!Number.isInteger(want) || want < 1) throw new ToolError("Revisions are whole numbers from 1");
  if (want === a.el.revision && (a.full || a.viewerRevision === a.el.revision)) return { revision: want, content: a.el.content, meta: a.el.meta };
  if (!a.full && want > a.viewerRevision) throw new ToolError(`Revision ${want} is not available to you (you can use revision ${a.viewerRevision})`);
  const r = await db.libraryElementRevision.findUnique({ where: { elementId_revision: { elementId: a.el.id, revision: want } } });
  if (!r) throw new ToolError(`"${a.el.name}" has no revision ${want} (newest: ${a.full ? a.el.revision : a.viewerRevision})`);
  return { revision: r.revision, content: r.content, meta: r.meta || a.el.meta };
}

function diffText(kind: string, name: string, from: { revision: number; content: string }, to: { revision: number; content: string }): string[] {
  try {
    if (kind === "BLOCK") return blockDiff(JSON.parse(from.content) as BlockContent, JSON.parse(to.content) as BlockContent);
    return symbolDiff(parseElmt(from.content, { id: name }), parseElmt(to.content, { id: name }));
  } catch {
    return ["(could not compare the two revisions)"];
  }
}

/** what the person may do with it now, as tool calls */
function nextSteps(env: Env, a: Access): string[] {
  const el = a.el;
  const out: string[] = [];
  const live = el.visibility === "ORG" && (el.status === "APPROVED" || el.status === "PUBLISHED");
  if (a.canEdit) out.push("change it (update_library_component; create_component revise= for the drawing)");
  if (a.canManage && el.status !== "PENDING_APPROVAL" && el.status !== "DEPRECATED" && !live && can(env.ctx, "library.publish")) out.push("submit it to the organization (library_workflow submit)");
  if (a.canManage && el.status === "PENDING_APPROVAL") out.push("withdraw the request (library_workflow withdraw)");
  if (a.canApprove && el.status === "PENDING_APPROVAL") out.push("approve it or send it back with a reason (library_workflow approve / reject)");
  if (a.canDeprecate) out.push(el.status === "DEPRECATED" ? "bring it back (library_workflow undeprecate)" : "deprecate it (library_workflow deprecate)");
  if (a.canManage) out.push("share it with people (share_library_component)", "delete it (delete_library_component)");
  out.push("make your own copy (duplicate_library_component)");
  return out;
}

export const LIBRARY_TOOLS: Tool[] = [
  tool({
    name: "get_library_component",
    title: "Read a library component",
    area: "Library & blocks",
    description:
      "Everything about one library component (symbol or block) for using or reviewing it: a picture with pin numbers, status and who owns / approved it, category, prefix and part data, every pin (number, name, position, side), rule checks (duplicate pin numbers, pins off the grid, floating pins, missing prefix …), what changed since the approved revision when a new one awaits approval (or between any two revisions: compare_with), revision history, the drawings that use it, its documents, and what you may do with it. Components awaiting approval: search_library scope: pending.",
    access: "read",
    annotations: { readOnlyHint: true },
    input: z.object({
      library_id: libraryId,
      revision: z.number().int().min(1).optional().describe("A revision (default: the newest you may see)"),
      compare_with: z.number().int().min(1).optional().describe("Also list what changed from this revision to the one shown"),
      picture: z.boolean().optional().describe("false = no picture (default true)"),
      xml: z.boolean().optional().describe("true = also return the element file (.elmt XML; a block's JSON)"),
    }),
    run: async (x, env) => {
      const a = await find(env, x.library_id);
      const el = a.el;
      const block = el.kind === "BLOCK";
      const cur = await revisionOf(a, x.revision ?? a.viewerRevision);
      const rawMeta = J.parse<Record<string, unknown>>(el.meta, {});
      const approvedRev = Number(rawMeta[APPROVED_REV_KEY]) || null;
      const pinned = !a.full && cur.revision !== el.revision;
      const status = pinned ? "APPROVED" : el.status;
      const users = await db.user.findMany({ where: { id: { in: [el.ownerId, el.approvedById ?? ""].filter(Boolean) } }, select: { id: true, name: true } });
      const uname = (u: string | null) => users.find((n) => n.id === u)?.name ?? "someone";
      const meta = publicMeta(cur.meta);
      const tags = J.parse<string[]>(el.tags, []);
      const newest = a.full ? el.revision : a.viewerRevision;

      const lines: string[] = [
        `"${el.name}" — library ${kindWord(el.kind)}, library_id ${el.id}`,
        `Status: ${statusText(status)} · revision ${cur.revision}${cur.revision !== newest ? ` (newest ${newest})` : ""}${approvedRev && approvedRev !== cur.revision ? ` · approved revision ${approvedRev}` : ""} · ${el.visibility === "ORG" ? "organization" : el.visibility === "SHARED" ? "shared with people" : "private"} · owner ${uname(el.ownerId)} · library "${el.library.name}"`,
      ];
      if (el.approvedAt && el.approvedById) lines.push(`Approved by ${uname(el.approvedById)} on ${day(el.approvedAt)}`);
      if (a.full && typeof rawMeta[REJECT_KEY] === "string") lines.push(`Sent back by the reviewer: ${rawMeta[REJECT_KEY]}`);
      if (el.status === "DEPRECATED" && typeof rawMeta.deprecationNote === "string") lines.push(`Deprecated: ${rawMeta.deprecationNote}`);
      lines.push(`Category: ${categoryText(el.category) || "(none)"} · prefix ${el.prefix || "(none)"}${tags.length ? ` · tags ${tags.join(", ")}` : ""}`);
      if (el.description) lines.push(`Description: ${el.description}`);
      const data = Object.entries(meta).filter(([k]) => k !== "derivedFrom");
      if (data.length) lines.push(`Data: ${data.map(([k, v]) => `${k} ${v}`).join("; ")}`);
      if (meta.derivedFrom) lines.push(`Copied from: ${meta.derivedFrom}`);
      if (el.license || el.attribution || el.source) lines.push(`Origin: ${[el.source, el.license && `licence ${el.license}`, el.attribution && `by ${el.attribution}`].filter(Boolean).join(" · ")}`);

      const content: Content[] = [];
      let xml = cur.content;
      if (block) {
        const c = JSON.parse(cur.content) as BlockContent;
        lines.push("", blockText(c));
        if (x.picture !== false)
          try {
            content.push({ type: "image", data: Buffer.from(svgToPng(blockSvg(c, el.name), 900)).toString("base64"), mimeType: "image/png" });
          } catch {}
      } else {
        const def = parseElmt(cur.content, { id: el.id, category: el.category });
        lines.push("", symbolText(def), "", checksText(symbolChecks(def, { name: el.name, category: el.category, prefix: el.prefix || def.prefix, description: el.description, meta })));
        if (x.picture !== false)
          try {
            content.push({ type: "image", data: Buffer.from(svgToPng(elementSvg(def, { label: `${el.prefix || def.prefix || "?"}1`, pinNumbers: true, pad: 6 }), 480)).toString("base64"), mimeType: "image/png" });
          } catch {}
        xml = def.xml ?? cur.content;
      }

      // what a reviewer needs first: the change against what the organization uses now
      const base = x.compare_with ?? (a.full && approvedRev && approvedRev !== cur.revision && approvedRev < cur.revision ? approvedRev : null);
      if (base && base !== cur.revision) {
        const from = await revisionOf(a, base);
        const d = diffText(el.kind, el.name, from, cur);
        lines.push("", `Changes from revision ${base}${base === approvedRev ? " (approved)" : ""} to ${cur.revision}:`, ...(d.length ? d.map((s) => `  ${s}`) : ["  none in the " + (block ? "contents" : "symbol")]));
      } else if (el.status === "PENDING_APPROVAL" && a.full && !approvedRev) lines.push("", "First submission: there is no approved revision to compare with.");

      const revs = await db.libraryElementRevision.findMany({ where: { elementId: el.id, ...(a.full ? {} : { revision: { lte: a.viewerRevision } }) }, orderBy: { revision: "desc" }, take: 12, select: { revision: true, note: true, userId: true, createdAt: true } });
      if (revs.length) {
        const names = new Map((await db.user.findMany({ where: { id: { in: [...new Set(revs.map((r) => r.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
        lines.push("", "Revisions:", ...revs.map((r) => `  ${r.revision} · ${day(r.createdAt)} · ${names.get(r.userId) ?? "someone"} · ${r.note || "-"}${r.revision === approvedRev ? " · approved" : ""}`));
      }
      const usage = await elementUsage(env.ctx, el.id);
      lines.push("", usage.count ? `Used in ${usage.count}${usage.count >= 50 ? "+" : ""} project versions: ${usage.usages.slice(0, 12).map((u) => `${u.projectName} v${u.label} (${statusLabel(u.status).toLowerCase()})`).join(", ")}${usage.count > 12 ? " …" : ""}` : "Used in: no drawing yet");
      const docs = await libraryDocs(env.ctx, el.id).catch(() => null);
      if (docs?.documents.length) lines.push("Documents:", ...docs.documents.map((d) => `  ${d.id} · ${d.kind.toLowerCase()} · ${d.title} · ${d.url ?? `${env.origin ?? ""}${d.href}`}`));
      if (a.full && el.visibility === "SHARED") {
        const sh = await sharingOf(el.id);
        if (sh.shares.length) lines.push(`Shared with: ${sh.shares.map((s) => `${s.name}${s.canEdit ? " (can edit)" : ""}`).join(", ")}`);
      }
      lines.push("", `You may: ${nextSteps(env, a).join("; ")}.`, `Open in Volt: ${env.origin ?? ""}/library/${el.id}`);
      content.push({ type: "text", text: lines.join("\n") });
      if (x.xml) content.push({ type: "text", text: xml.length > 200_000 ? `${xml.slice(0, 200_000)}\n… (cut at 200 000 characters)` : xml });
      return { content };
    },
  }),

  tool({
    name: "update_library_component",
    title: "Change a library component",
    area: "Library & blocks",
    description:
      "Change the record of a library component you may edit (yours, one shared with you for editing, or any as an administrator): name, category, prefix, description, tags, manufacturer, part number and other data fields; pin numbers / names of a symbol; or restore an older revision. Name, category and data change in place; pins and restoring make a new revision — for a component the organization uses, that revision waits for approval when the workspace requires it (people keep the approved one meanwhile). Redraw a symbol with create_component revise=<library_id>.",
    access: "edit",
    input: z.object({
      library_id: libraryId,
      name: z.string().trim().min(1).max(200).optional(),
      category: z.string().max(400).optional().describe("Library folder path, e.g. 'Relays & contactors/Safety relays'"),
      prefix: z.string().max(16).optional().describe("IEC 81346 letter(s) for the reference: K, Q, F, X …"),
      description: z.string().max(4000).optional(),
      tags: z.array(z.string().max(60)).max(40).optional().describe("Replaces the tags"),
      manufacturer: z.string().max(200).optional(),
      part_number: z.string().max(200).optional(),
      data: z.record(z.string().max(60), z.string().max(500)).optional().describe('Other data fields by name (rating, supplier, function …); "" removes one'),
      license: z.string().max(400).optional(),
      attribution: z.string().max(1000).optional(),
      source: z.string().max(1000).optional(),
      pins: z
        .array(z.object({ pin: z.string().describe("The pin now: its number, else its name"), number: z.string().max(16).optional(), name: z.string().max(32).optional() }))
        .max(256)
        .optional()
        .describe("Renumber / rename pins of a symbol (new revision)"),
      restore_revision: z.number().int().min(1).optional().describe("Make this older revision the newest again (new revision)"),
      note: z.string().max(400).optional().describe("What changed and why — shown in the revision history and to the approver"),
    }),
    run: async (x, env) => {
      assertCanEdit(env, "change the library");
      const a = await find(env, x.library_id);
      const el = a.el;
      if (!a.canEdit) throw new ToolError(`You cannot edit "${el.name}" — only its owner, people it is shared with for editing, and administrators can. duplicate_library_component makes your own copy.`);
      if (x.pins?.length && x.restore_revision) throw new ToolError("Either restore a revision or change pins, not both in one call");
      const patch: Parameters<typeof updateElement>[2] = { baseRevision: el.revision };
      const did: string[] = [];
      if (x.name !== undefined && x.name !== el.name) ((patch.name = x.name), did.push(`name → "${x.name}"`));
      if (x.category !== undefined) ((patch.category = x.category), did.push(`category → ${x.category || "(none)"}`));
      if (x.prefix !== undefined) ((patch.prefix = x.prefix), did.push(`prefix → ${x.prefix || "(none)"}`));
      if (x.description !== undefined) ((patch.description = x.description), did.push("description"));
      if (x.tags !== undefined) ((patch.tags = x.tags), did.push(`tags → ${x.tags.join(", ") || "(none)"}`));
      if (x.license !== undefined) ((patch.license = x.license || null), did.push("licence"));
      if (x.attribution !== undefined) ((patch.attribution = x.attribution || null), did.push("attribution"));
      if (x.source !== undefined) ((patch.source = x.source || null), did.push("source"));
      if (x.manufacturer !== undefined || x.part_number !== undefined || x.data) {
        const meta = publicMeta(el.meta);
        const set = (k: string, v: string) => {
          if (v.trim()) meta[k] = v.trim();
          else delete meta[k];
          did.push(`${k} → ${v.trim() || "(removed)"}`);
        };
        if (x.manufacturer !== undefined) set("manufacturer", x.manufacturer);
        if (x.part_number !== undefined) set("partNumber", x.part_number);
        for (const [k, v] of Object.entries(x.data ?? {})) if (!k.startsWith("__")) set(k, v);
        patch.meta = meta;
      }
      if (x.pins?.length) {
        if (el.kind !== "ELEMENT") throw new ToolError("A block has no pins of its own — change the symbols inside it");
        const def = parseElmt(el.content, { id: el.id, category: el.category });
        for (const p of x.pins) {
          const q = p.pin.trim();
          const hits = def.pins.filter((d) => d.number === q);
          const pin = hits.length === 1 ? hits[0] : hits.length ? null : (def.pins.filter((d) => d.name === q).length === 1 ? def.pins.find((d) => d.name === q)! : null);
          if (!pin) throw new ToolError(`${hits.length > 1 ? `${hits.length} pins have the number` : "No single pin is called"} "${q}" on "${el.name}" (pins: ${def.pins.map((d) => d.number || d.name || "?").join(", ")})`);
          if (p.number !== undefined) pin.number = p.number.trim();
          if (p.name !== undefined) pin.name = p.name.trim();
          did.push(`pin ${q} → ${[p.number !== undefined && `number ${p.number || "(none)"}`, p.name !== undefined && `name ${p.name || "(none)"}`].filter(Boolean).join(", ")}`);
        }
        const dup = def.pins.map((d) => d.number || d.name).filter((n, i, all) => n && all.indexOf(n) !== i);
        if (dup.length) throw new ToolError(`That would give two pins the number ${[...new Set(dup)].join(", ")} — pin numbers must be unique`);
        // def.xml is kept: the element file is rewritten losslessly, only the pins change
        patch.content = serializeElmt({ ...def, uuid: el.uuid });
      }
      if (x.restore_revision) {
        const r = await revisionOf(a, x.restore_revision);
        if (r.content === el.content) throw new ToolError(`Revision ${x.restore_revision} is identical to the current one`);
        patch.content = r.content;
        did.push(`restored revision ${x.restore_revision}`);
      }
      if (!did.length) throw new ToolError("Nothing to change — give at least one field");
      patch.note = `${x.note?.trim() || (x.restore_revision ? `Restored revision ${x.restore_revision}` : "Updated")} (via ${via(env)})`.slice(0, 500);
      const res = await updateElement(env.ctx, a, patch);
      const rev = res.revision !== el.revision ? ` It is now revision ${res.revision}${res.status === "PENDING_APPROVAL" ? " and waits for approval — the organization keeps using the approved revision until then" : ""}.` : "";
      return `Changed "${patch.name ?? el.name}" (library_id ${el.id}): ${did.join("; ")}.${rev}${res.revision !== el.revision ? " Drawings that use it: update_from_library." : ""}`;
    },
  }),

  tool({
    name: "library_workflow",
    title: "Submit, approve or deprecate library components",
    area: "Library & blocks",
    description: `The library's approval workflow, as the person who owns this access token and with their role:
- submit: publish your component to the organization — it goes live at once, or waits for an approver when the workspace requires approval (an approver's own components are approved directly);
- approve (library approvers): a component awaiting approval becomes the organization's approved revision;
- reject (library approvers): send it back to its author as a draft — reason required, say exactly what to fix;
- withdraw: take back your own pending request;
- deprecate / undeprecate (approvers, administrators): hide it from new use (placed copies stay), or bring it back.
Review first: search_library scope: pending, then get_library_component for the picture, pins, checks and what changed. Approve or reject only when the person asked you to decide; otherwise report your findings and let them decide. The decision is recorded in their name, with this token, in the audit log, and the author is notified.`,
    access: "edit",
    input: z.object({
      library_ids: z.array(libraryId).min(1).max(50).describe("One or more components"),
      action: z.enum(["submit", "approve", "reject", "withdraw", "deprecate", "undeprecate"]),
      reason: z.string().max(2000).optional().describe("reject: what the author must change (required). approve: a comment for the author. deprecate: why, and what to use instead"),
    }),
    run: async (x, env) => {
      assertCanEdit(env, "use the library workflow");
      assertMember(env.ctx);
      if ((x.action === "approve" || x.action === "reject") && !env.ctx.settings.mcp.allowLibraryApproval) throw new ToolError("Assistants may not approve or reject library components in this workspace (Administration → AI assistants). Report your findings; the approver decides in Library.");
      if (x.action === "reject" && !x.reason?.trim()) throw new ToolError("Give a reason so the author can fix it");
      rateLimit(`mcp.library:${env.token.id}`, 120);
      const done: string[] = [], failed: string[] = [];
      for (const ref of [...new Set(x.library_ids)]) {
        let name = ref;
        try {
          const a = await find(env, ref);
          name = `"${a.el.name}" (${a.el.id})`;
          const status = await libraryWorkflow(env.ctx, a, x.action === "submit" ? "publish" : x.action, x.reason?.trim() || undefined, via(env));
          const what =
            x.action === "submit"
              ? status === "PENDING_APPROVAL"
                ? "submitted — waits for a library approver"
                : status === "APPROVED"
                  ? "published to the organization and approved (you are an approver)"
                  : "published to the organization"
              : x.action === "approve"
                ? `approved — revision ${a.el.revision} is now the organization's`
                : x.action === "reject"
                  ? "sent back to its author as a draft"
                  : x.action === "withdraw"
                    ? "request withdrawn — a draft again"
                    : x.action === "deprecate"
                      ? "deprecated"
                      : `back in use (${statusText(status)})`;
          done.push(`${name}: ${what}`);
        } catch (e) {
          if (e instanceof HttpError || e instanceof ToolError) failed.push(`${name}: ${e.message}`);
          else throw e;
        }
      }
      const text = [...done, ...(failed.length ? [`Not done (${failed.length}):`, ...failed.map((f) => `  ${f}`)] : [])].join("\n");
      return done.length ? text : { content: [{ type: "text", text }], isError: true };
    },
  }),

  tool({
    name: "share_library_component",
    title: "Share a library component",
    area: "Library & blocks",
    description: "Share your library component with named people of the workspace (by e-mail; can_edit lets them change it), or make it private again. people replaces the current list ([] = nobody). For the whole organization use library_workflow submit; visibility private also takes a component back out of the organization (it becomes a private draft; drawings keep their copies).",
    access: "edit",
    input: z.object({
      library_id: libraryId,
      people: z.array(z.object({ email: z.string().email(), can_edit: z.boolean().optional() })).max(200).optional(),
      visibility: z.enum(["private", "shared"]).optional(),
    }),
    run: async (x, env) => {
      assertCanEdit(env, "change sharing in the library");
      const a = await find(env, x.library_id);
      if (x.people === undefined && !x.visibility) throw new ToolError("Give people and / or visibility");
      const vis = x.visibility === "private" ? "PRIVATE" : x.visibility === "shared" ? "SHARED" : undefined;
      const r = await shareElement(env.ctx, a, { visibility: vis, shares: x.visibility === "private" && x.people === undefined ? [] : x.people?.map((p) => ({ email: p.email, canEdit: !!p.can_edit })) }, via(env));
      return `"${a.el.name}" is ${r.visibility === "ORG" ? "in the organization library" : r.visibility === "SHARED" ? "shared" : "private"} (${statusText(r.status)})${r.shares.length ? ` — with ${r.shares.map((s) => `${s.name}${s.canEdit ? " (can edit)" : ""}`).join(", ")}` : ""}.${r.errors.length ? ` Not added: ${r.errors.join("; ")}.` : ""}`;
    },
  }),

  tool({
    name: "duplicate_library_component",
    title: "Copy a library component",
    area: "Library & blocks",
    description: "Make your own copy of a library component (symbol or block) in your personal library — a private draft with a new identity, to change without touching the original (e.g. a variant of an approved component).",
    access: "edit",
    input: z.object({ library_id: libraryId, name: z.string().trim().min(1).max(200).optional().describe('Name of the copy (default "<name> (copy)")') }),
    run: async (x, env) => {
      assertCanEdit(env, "add to the library");
      const a = await find(env, x.library_id);
      const c = await duplicateElement(env.ctx, a, { name: x.name }, via(env));
      return `Copied "${a.el.name}" rev ${c.from} to "${c.name}" in your personal library — library_id ${c.id} (private draft).`;
    },
  }),

  tool({
    name: "delete_library_component",
    title: "Delete a library component",
    area: "Library & blocks",
    description: "Delete a library component with its revisions and documents — only its owner or an administrator, and only when the person asked for it. It cannot be undone. Drawings that use it keep their copy of the symbol but lose the link to the library. For a component the organization uses, prefer library_workflow deprecate.",
    access: "edit",
    annotations: { destructiveHint: true },
    input: z.object({ library_id: libraryId, even_if_used: z.boolean().optional().describe("true = delete although drawings use it") }),
    run: async (x, env) => {
      assertCanEdit(env, "delete from the library");
      const a = await find(env, x.library_id);
      if (!a.canManage) throw new ToolError(`Only the owner or an administrator can delete "${a.el.name}"`);
      const usage = await elementUsage(env.ctx, a.el.id);
      if (usage.count && !x.even_if_used) throw new ToolError(`"${a.el.name}" is used in ${usage.count}${usage.count >= 50 ? "+" : ""} project versions (${usage.usages.slice(0, 6).map((u) => `${u.projectName} v${u.label}`).join(", ")}${usage.count > 6 ? " …" : ""}). Deprecate it instead (library_workflow deprecate), or pass even_if_used: true — the drawings keep their copy of the symbol.`);
      await deleteElement(env.ctx, a, via(env));
      return `Deleted the library ${kindWord(a.el.kind)} "${a.el.name}" (${plural(a.el.revision, "revision")})${usage.count ? `; ${usage.count} project versions keep their copy` : ""}.`;
    },
  }),

  tool({
    name: "manage_library_documents",
    title: "Datasheets and documents of a library component",
    area: "Library & blocks",
    description: "Add links to datasheets, spec sheets, manuals, certificates or CAD files on a library component (every placed copy shows them), or remove documents (ids from get_library_component). Files themselves are uploaded in Library.",
    access: "edit",
    input: z.object({
      library_id: libraryId,
      add: z
        .array(
          z.object({
            url: z.string().trim().max(2000).describe("https://… link to the document"),
            title: z.string().trim().max(200).optional(),
            kind: z.enum(["datasheet", "spec", "manual", "certificate", "drawing", "cad", "other"]).optional(),
            manufacturer: z.string().trim().max(200).optional(),
            part_number: z.string().trim().max(200).optional(),
          }),
        )
        .max(20)
        .optional(),
      remove: z.array(z.string()).max(50).optional().describe("Document ids"),
    }),
    run: async (x, env) => {
      assertCanEdit(env, "change library documents");
      const a = await find(env, x.library_id);
      const { ctx } = env;
      if (!x.add?.length && !x.remove?.length) throw new ToolError("Give documents to add or remove");
      // documents do not change the symbol: anyone who may publish to the library can add them
      const mayAdd = a.canEdit || (!isGuestCtx(ctx) && can(ctx, "library.publish"));
      const out: string[] = [];
      for (const d of x.add ?? []) {
        if (!mayAdd) throw new ToolError(`You cannot add documents to "${a.el.name}"`);
        if (!/^https?:\/\//i.test(d.url)) throw new ToolError(`Links must start with http:// or https:// (${d.url})`);
        let title = d.title;
        try {
          const u = new URL(d.url);
          title ||= decodeURIComponent(u.pathname.split("/").pop() || "") || u.hostname;
        } catch {
          throw new ToolError(`Not a valid link: ${d.url}`);
        }
        const kind = (d.kind ?? "datasheet").toUpperCase() as (typeof DOC_KINDS)[number];
        const meta = publicMeta(a.el.meta);
        const row = await db.partDocument.create({
          data: { workspaceId: ctx.workspace.id, scope: "LIBRARY", libraryElementId: a.el.id, kind, title: title!, url: d.url, manufacturer: d.manufacturer || meta.manufacturer || null, partNumber: d.part_number || meta.partNumber || null, createdById: ctx.user.id },
          select: { id: true },
        });
        await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "document.add", data: { title, kind, scope: "LIBRARY", partNumber: d.part_number ?? meta.partNumber, via: via(env) } });
        out.push(`added ${kind.toLowerCase()} "${title}" (${row.id})`);
      }
      for (const id of x.remove ?? []) {
        const d = await db.partDocument.findUnique({ where: { id }, select: { id: true, title: true, scope: true, libraryElementId: true, createdById: true, workspaceId: true } });
        if (!d || d.scope !== "LIBRARY" || d.libraryElementId !== a.el.id || d.workspaceId !== ctx.workspace.id) throw new ToolError(`"${a.el.name}" has no document ${id} — get_library_component lists them`);
        if (!a.canEdit && d.createdById !== ctx.user.id) throw new ToolError(`You cannot remove "${d.title}" — only who added it or who may edit the component`);
        await db.partDocument.delete({ where: { id } });
        await audit({ workspaceId: ctx.workspace.id, actorId: ctx.user.id, type: "document.remove", data: { title: d.title, scope: "LIBRARY", via: via(env) } });
        out.push(`removed "${d.title}"`);
      }
      return `"${a.el.name}": ${out.join("; ")}.`;
    },
  }),
];
