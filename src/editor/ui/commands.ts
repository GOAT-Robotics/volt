"use client";
import { autoLinkReports } from "@/core/reports";
import { insertTerminalDiagram } from "@/core/render/terminal-diagram";
import { collectStrips } from "@/core/terminals";
import { applyRefChanges, deleteImpact, needsConfirmation, planCloseGaps } from "@/core/impact";
import { applyWireNumbers, planWireNumbers } from "@/core/wirenumber";
import { closeGapsDefault, performDelete } from "./dialogs/DeleteDialog";
import { setCommentsHidden, useEditor, type EditorStore } from "../store";
import type { EditorUI } from "./context";
import {
  copySelection,
  deleteSelection,
  emptySel,
  scaleElements,
  getPage,
  mirrorSelection,
  moveSelection,
  pasteClip,
  rotateSelection,
  selSize,
  type Clip,
} from "@/core/ops";
import { newPage } from "@/core/doc";
import { newCover } from "@/core/render/cover";
import { convertShapesToWires, isOpenPath } from "@/core/shapes";
import { straightenWires, type StraightenResult } from "@/core/straighten";
import { INFO_BLOCK, MATE_LABEL, resetLabel, XREF_LABEL } from "@/core/label-place";
import { freePins, setNoConnect } from "@/core/noconnect";
import { projectNets } from "@/core/erc";
import { uid } from "@/core/ids";
import { alignItems, arrangeCount, arrangeItems, centreLabels, centreOn, distributeItems, referenceItem, type AlignMode, type Axis } from "@/core/arrange";
import { docStyles } from "@/core/render/scene";
import { measureText } from "@/core/render/canvas";

export type Command = {
  id: string;
  label: string;
  section: "Edit" | "View" | "Tools" | "Arrange" | "Page" | "Project" | "Review" | "Help";
  keys?: string; // display
  enabled?: (s: EditorStore) => boolean;
  run: (ui: EditorUI, s: EditorStore) => void | Promise<void>;
};

let clipboard: Clip | null = null;
const editable = (s: EditorStore) => !s.version || s.version.editable;
const hasSel = (s: EditorStore) => selSize(s.sel) > 0;
const hasEls = (s: EditorStore) => s.sel.elements.length > 0;
const hasShapes = (s: EditorStore) => (s.sel.shapes?.length ?? 0) > 0;
const selLines = (s: EditorStore) => s.page().shapes.filter((x) => s.sel.shapes?.includes(x.id) && isOpenPath(x));

function convertLines(ui: EditorUI, s: EditorStore, ids: string[]) {
  if (!ids.length) return ui.toast("No drawn lines to convert");
  let r: ReturnType<typeof convertShapesToWires> | null = null;
  s.apply("Convert lines to wires", (d) => void (r = convertShapesToWires(d, getPage(d, s.pageId), ids)));
  const res = r as ReturnType<typeof convertShapesToWires> | null;
  if (!res) return;
  s.setSel({ ...emptySel(), wires: res.wires });
  ui.toast(`Converted ${res.converted} line${res.converted === 1 ? "" : "s"} into ${res.wires.length} wire${res.wires.length === 1 ? "" : "s"}${res.pinEnds ? ` · ${res.pinEnds} end${res.pinEnds === 1 ? "" : "s"} connected to pins` : ""}`);
}

export const COMMANDS: Command[] = [
  { id: "undo", label: "Undo", section: "Edit", keys: "⌘Z", enabled: (s) => editable(s) && s.past.length > 0, run: (_, s) => s.undo() },
  { id: "redo", label: "Redo", section: "Edit", keys: "⇧⌘Z", enabled: (s) => editable(s) && s.future.length > 0, run: (_, s) => s.redo() },
  {
    id: "copy",
    label: "Copy",
    section: "Edit",
    keys: "⌘C",
    enabled: hasSel,
    run: (ui, s) => {
      clipboard = copySelection(s.doc, s.page(), s.sel);
      try {
        navigator.clipboard?.writeText(JSON.stringify({ volt: 1, clip: clipboard })).catch(() => {});
      } catch {}
      ui.toast(`Copied ${selSize(s.sel)} object${selSize(s.sel) > 1 ? "s" : ""}`);
    },
  },
  {
    id: "cut",
    label: "Cut",
    section: "Edit",
    keys: "⌘X",
    enabled: (s) => editable(s) && hasSel(s),
    run: (ui, s) => {
      clipboard = copySelection(s.doc, s.page(), s.sel);
      const sel = s.sel;
      s.apply("Cut", (d) => deleteSelection(d, getPage(d, s.pageId), sel), { sel: emptySel() });
    },
  },
  {
    id: "paste",
    label: "Paste",
    section: "Edit",
    keys: "⌘V",
    enabled: (s) => editable(s),
    run: async (ui, s) => {
      let clip = clipboard;
      if (!clip) {
        try {
          const t = await navigator.clipboard?.readText();
          const j = t ? JSON.parse(t) : null;
          if (j?.volt === 1) clip = j.clip;
        } catch {}
      }
      if (!clip) return ui.toast("Clipboard is empty");
      const c = clip;
      const at = ui.engine.current?.contextPoint;
      let off = { x: 20, y: 20 };
      if (at && c.elements[0]) off = { x: Math.round((at.x - c.elements[0].x) / 10) * 10, y: Math.round((at.y - c.elements[0].y) / 10) * 10 };
      let sel = emptySel();
      s.apply("Paste", (d) => {
        sel = pasteClip(d, getPage(d, s.pageId), c, off);
      });
      useEditor.getState().setSel(sel);
    },
  },
  {
    id: "duplicate",
    label: "Duplicate",
    section: "Edit",
    keys: "⌘D",
    enabled: (s) => editable(s) && hasSel(s),
    run: (_, s) => {
      const clip = copySelection(s.doc, s.page(), s.sel);
      let sel = emptySel();
      s.apply("Duplicate", (d) => {
        sel = pasteClip(d, getPage(d, s.pageId), clip, { x: 20, y: 20 });
      });
      useEditor.getState().setSel(sel);
    },
  },
  {
    id: "delete",
    label: "Delete",
    section: "Edit",
    keys: "Del",
    enabled: (s) => editable(s) && hasSel(s),
    run: (ui, s) => {
      const sel = s.sel;
      const n = selSize(sel);
      // anything used elsewhere (cross references, blocks, other sheets, broken connections …) asks first
      const impact = deleteImpact(s.doc, s.page(), sel, { comments: s.comments.map((c) => ({ id: c.id, anchor: c.anchor, status: c.status, body: c.body, pageId: c.pageId })) });
      if (needsConfirmation(impact)) return ui.openDialog("delete", { sel, impact });
      const gaps = closeGapsDefault(s.doc) ? [...new Set(impact.freedRefs.map((r) => /^(.*?)(\d+)$/.exec(r)?.[1]).filter((p): p is string => !!p))] : null;
      let res = { renamed: 0, wires: 0 };
      s.apply("Delete", (d) => void (res = performDelete(d, s.pageId, sel, { related: [], closeGaps: gaps, renumberWires: false })), { sel: emptySel() });
      if (res.renamed) ui.toast(`Deleted · ${res.renamed} reference${res.renamed === 1 ? "" : "s"} renumbered to close the gap`, { undo: true });
      ui.announce(`Deleted ${n} object${n > 1 ? "s" : ""}`);
    },
  },
  {
    id: "selectAll",
    label: "Select all",
    section: "Edit",
    keys: "⌘A",
    run: (_, s) => {
      const p = s.page();
      s.setSel({ elements: p.elements.map((e) => e.id), wires: p.wires.map((w) => w.id), junctions: p.junctions.map((j) => j.id), texts: p.texts.map((t) => t.id), shapes: p.shapes.map((x) => x.id) });
    },
  },
  { id: "selectNet", label: "Select connected net", section: "Edit", keys: "N", enabled: hasSel, run: (ui) => ui.engine.current?.selectNet() },
  {
    id: "selectSame",
    label: "Select all instances of this element",
    section: "Edit",
    enabled: (s) => s.sel.elements.length === 1,
    run: (_, s) => {
      const e = s.page().elements.find((x) => x.id === s.sel.elements[0]);
      if (!e) return;
      s.setSel({ ...emptySel(), elements: s.page().elements.filter((x) => x.defId === e.defId).map((x) => x.id) });
    },
  },
  {
    id: "lock",
    label: "Lock / unlock",
    section: "Arrange",
    keys: "⌘L",
    enabled: (s) => editable(s) && hasEls(s),
    run: (_, s) => {
      const ids = new Set(s.sel.elements);
      const anyUnlocked = s.page().elements.some((e) => ids.has(e.id) && !e.locked);
      s.apply(anyUnlocked ? "Lock" : "Unlock", (d) => getPage(d, s.pageId).elements.forEach((e) => ids.has(e.id) && (e.locked = anyUnlocked)));
    },
  },
  {
    id: "hide",
    label: "Hide selected",
    section: "Arrange",
    enabled: (s) => editable(s) && hasEls(s),
    run: (_, s) => {
      const ids = new Set(s.sel.elements);
      s.apply("Hide", (d) => getPage(d, s.pageId).elements.forEach((e) => ids.has(e.id) && (e.hidden = true)), { sel: emptySel() });
    },
  },
  {
    id: "showAll",
    label: "Show hidden elements",
    section: "Arrange",
    enabled: (s) => editable(s) && s.page().elements.some((e) => e.hidden),
    run: (_, s) => void s.apply("Show all", (d) => getPage(d, s.pageId).elements.forEach((e) => (e.hidden = false))),
  },
  { id: "rotate", label: "Rotate 90° clockwise", section: "Arrange", keys: "R", enabled: (s) => editable(s) && (hasEls(s) || hasShapes(s) || s.tool === "place"), run: (ui, s) => void (ui.engine.current?.rotatePlacement() || s.apply("Rotate", (d) => rotateSelection(d, getPage(d, s.pageId), s.sel, true))) },
  { id: "rotateCcw", label: "Rotate 90° counter-clockwise", section: "Arrange", keys: "⇧R", enabled: (s) => editable(s) && (hasEls(s) || hasShapes(s)), run: (_, s) => void s.apply("Rotate", (d) => rotateSelection(d, getPage(d, s.pageId), s.sel, false)) },
  {
    id: "rotateRefText",
    label: "Rotate reference text (follow component → horizontal → vertical)",
    section: "Arrange",
    keys: "⌥R",
    enabled: (s) => editable(s) && hasEls(s),
    run: (_, s) =>
      void s.apply("Rotate reference text", (d) => {
        const pg = getPage(d, s.pageId);
        for (const id of s.sel.elements) {
          const e = pg.elements.find((x) => x.id === id);
          const t = e?.texts.find((x) => x.info === "label");
          if (!t) continue;
          t.rotation = t.rotation === undefined ? 0 : t.rotation === 0 ? 90 : undefined;
          if (t.rotation === undefined) delete t.rotation;
        }
      }),
  },
  ...([
    ["scaleUp", "Enlarge component (+10 %)", "]", 1.1],
    ["scaleDown", "Shrink component (−10 %)", "[", 1 / 1.1],
    ["scaleReset", "Component at normal size (100 %)", undefined, 0],
  ] as const).map(
    ([id, label, keys, f]): Command => ({
      id,
      label,
      section: "Arrange",
      keys,
      enabled: (s) => editable(s) && hasEls(s),
      run: (_, s) => void s.apply("Resize", (d) => scaleElements(d, getPage(d, s.pageId), s.sel.elements, (k) => (f === 0 ? 1 : k * f))),
    }),
  ),
  { id: "mirror", label: "Mirror", section: "Arrange", keys: "X", enabled: (s) => editable(s) && (hasEls(s) || hasShapes(s) || s.tool === "place"), run: (ui, s) => void (ui.engine.current?.mirrorPlacement() || s.apply("Mirror", (d) => mirrorSelection(d, getPage(d, s.pageId), s.sel))) },
  ...(["left", "center", "right", "top", "middle", "bottom"] as const).map(
    (a): Command => ({
      id: "align-" + a,
      label: `Align ${a}`,
      section: "Arrange",
      enabled: alignable,
      run: (_, s) => void s.apply(`Align ${a}`, (d) => alignSel(d, s, a)),
    }),
  ),
  {
    id: "centreLabels",
    label: "Centre labels on symbol (reference and cross-reference on the arrow / symbol centre line)",
    section: "Arrange",
    enabled: (s) => editable(s) && s.sel.elements.length > 0,
    run: (ui, s) =>
      void s.apply("Centre labels", (d) => {
        const n = centreLabels(d, getPage(d, s.pageId), s.sel.elements, docStyles(d), measureText);
        if (!n) ui.toast("Labels are already centred");
      }),
  },
  {
    id: "centreOn",
    label: "Centre on component (horizontally and vertically)",
    section: "Arrange",
    enabled: (s) => editable(s) && s.sel.elements.length > 0 && arrangeCount(s.page(), s.sel) - (s.page().elements.some((e) => e.id === s.sel.elements[0] && !e.locked) ? 1 : 0) > 0,
    run: (_, s) =>
      void s.apply("Centre on component", (d) => {
        const p = getPage(d, s.pageId);
        const ref = referenceItem(d, p, s.sel);
        if (ref) centreOn(d, p, arrangeItems(d, p, s.sel, docStyles(d), measureText), ref);
      }),
  },
  {
    id: "straighten",
    label: "Straighten wires (line the selected components up with what they connect to)",
    section: "Arrange",
    keys: "⇧S",
    enabled: editable,
    run: (ui, s) => straighten(ui, s, s.sel.elements.length ? s.sel.elements : [], s.sel.elements.length || !s.sel.wires.length ? undefined : s.sel.wires),
  },
  {
    id: "straightenPage",
    label: "Straighten all wires on this page (lines components up)",
    section: "Page",
    enabled: editable,
    run: (ui, s) => straighten(ui, s, s.page().elements.filter((e) => !e.locked).map((e) => e.id)),
  },
  { id: "distH", label: "Distribute horizontally (equal gaps)", section: "Arrange", enabled: (s) => editable(s) && arrangeCount(s.page(), s.sel) > 2, run: (_, s) => void s.apply("Distribute", (d) => distribute(d, s, "x")) },
  { id: "distV", label: "Distribute vertically (equal gaps)", section: "Arrange", enabled: (s) => editable(s) && arrangeCount(s.page(), s.sel) > 2, run: (_, s) => void s.apply("Distribute", (d) => distribute(d, s, "y")) },
  {
    id: "resetText",
    label: "Restore default label placement",
    section: "Arrange",
    enabled: (s) => editable(s) && hasEls(s),
    run: (_, s) => {
      const ids = new Set(s.sel.elements);
      s.apply("Restore label placement", (d) =>
        getPage(d, s.pageId).elements.forEach((e) => {
          if (!ids.has(e.id)) return;
          // texts, description block, cross-reference and counterpart label all back to their default places
          for (const id of [...e.texts.map((t) => t.id), INFO_BLOCK, XREF_LABEL, MATE_LABEL]) resetLabel(d, e, id);
        }),
      );
    },
  },
  {
    id: "resetOverrides",
    label: "Reset style overrides on selection",
    section: "Arrange",
    enabled: (s) => editable(s) && hasSel(s),
    run: (ui, s) => {
      const sel = s.sel;
      let n = 0;
      s.apply("Reset overrides", (d) => {
        const p = getPage(d, s.pageId);
        for (const e of p.elements)
          if (sel.elements.includes(e.id)) {
            for (const t of e.texts) if (t.override) (t.override = undefined), n++;
            if (e.outlineOverride) (e.outlineOverride = undefined), n++;
            if (e.frame) (e.frame = undefined), n++;
          }
        for (const t of p.texts) if (sel.texts.includes(t.id) && t.override) (t.override = undefined), n++;
      });
      ui.toast(n ? `Reset ${n} override${n > 1 ? "s" : ""}` : "No overrides on the selection");
    },
  },
  { id: "tool-select", label: "Select tool", section: "Tools", keys: "V", run: (_, s) => s.setTool("select") },
  { id: "tool-wire", label: "Wire tool", section: "Tools", keys: "W", enabled: editable, run: (_, s) => s.setTool("wire") },
  { id: "tool-shape", label: "Shape tool", section: "Tools", keys: "S", enabled: editable, run: (_, s) => s.setTool("shape") },
  ...(
    [
      ["rect", "Draw rectangle", "S 1"],
      ["ellipse", "Draw ellipse / circle", "S 2"],
      ["line", "Draw line", "S 3"],
      ["polygon", "Draw polygon", "S 4"],
      ["polyline", "Draw polyline", "S 5"],
      ["textbox", "Draw a text box (then type in it)", "B"],
      ["rounded", "Draw rounded box", "S 7"],
      ["arrow", "Draw arrow", "S 8"],
      ["diamond", "Draw diamond (decision)", "S 9"],
      ["hexagon", "Draw hexagon", undefined],
      ["triangle", "Draw triangle", undefined],
      ["parallelogram", "Draw parallelogram (input / output)", undefined],
      ["cylinder", "Draw cylinder (storage)", undefined],
      ["document", "Draw document shape", undefined],
    ] as const
  ).map(
    ([k, label, keys]): Command => ({
      id: `draw-${k}`,
      label,
      section: "Tools",
      keys,
      enabled: editable,
      run: (_, s) => {
        s.set("shapeKind", k);
        s.setTool("shape");
      },
    }),
  ),
  {
    id: "insertPicture",
    label: "Insert picture… (logo, photo, product view)",
    section: "Tools",
    enabled: editable,
    run: (ui, s) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg";
      input.onchange = async () => {
        const f = input.files?.[0];
        if (!f) return;
        const { readLogoFile, PICTURE_LIMITS } = await import("./logoUpload");
        const { logoSize } = await import("@/core/logos");
        const { uid } = await import("@/core/ids");
        try {
          const { name, logo, note } = await readLogoFile(f, PICTURE_LIMITS);
          const nat = logoSize(logo) ?? { w: 200, h: 150 };
          const eng = ui.engine.current;
          const vp = eng?.worldViewport() ?? { x: 0, y: 0, w: 800, h: 600 };
          // a third of the visible width at most, natural aspect ratio, on the grid
          const k = Math.min(1, (vp.w / 3) / nat.w, (vp.h / 3) / nat.h);
          const w = Math.round(nat.w * k), h = Math.round(nat.h * k);
          const g = s.doc.grid.size || 10;
          const x = Math.round((vp.x + vp.w / 2 - w / 2) / g) * g, y = Math.round((vp.y + vp.h / 2 - h / 2) / g) * g;
          const id = uid();
          s.apply(
            "Insert picture",
            (d) => getPage(d, s.pageId).shapes.push({ id, kind: "rect", pts: [{ x, y }, { x: x + w, y: y + h }], color: "#000000", width: 0, dash: "solid", fill: null, image: { ...logo, name } }),
            { sel: { ...emptySel(), shapes: [id] } },
          );
          ui.toast(`Picture added${note ? ` (${note})` : ""} — drag the corners to resize`);
        } catch (e) {
          ui.toast((e as Error).message, { tone: "error" });
        }
      };
      input.click();
    },
  },
  { id: "tool-text", label: "Text tool", section: "Tools", keys: "T", enabled: editable, run: (_, s) => s.setTool("text") },
  { id: "tool-noconnect", label: "No-connect tool (✕ on pins left open on purpose)", section: "Tools", keys: "Q", enabled: editable, run: (_, s) => s.setTool("noconnect") },
  {
    id: "noConnectFree",
    label: "Mark the free pins of the selection “no connect”",
    section: "Edit",
    enabled: (s) => editable(s) && hasEls(s),
    run: (ui, s) => {
      let n = 0;
      s.apply("No connect on free pins", (d) => {
        const ids = new Set(s.sel.elements);
        const nets = projectNets(d).netOfPin;
        for (const e of getPage(d, s.pageId).elements) {
          if (!ids.has(e.id)) continue;
          const free = freePins(d, e, nets).filter((p) => !e.noConnect?.includes(p));
          n += free.length;
          if (free.length) setNoConnect(e, free, true);
        }
      });
      ui.toast(n ? `${n} free pin${n === 1 ? "" : "s"} marked no connect` : "No free pins without the flag in the selection", { undo: n > 0 });
    },
  },
  {
    id: "noConnectClear",
    label: "Clear “no connect” on the selection",
    section: "Edit",
    enabled: (s) => editable(s) && hasEls(s) && s.page().elements.some((e) => s.sel.elements.includes(e.id) && e.noConnect?.length),
    run: (ui, s) =>
      void s.apply("Clear no connect", (d) => {
        const ids = new Set(s.sel.elements);
        for (const e of getPage(d, s.pageId).elements) if (ids.has(e.id)) delete e.noConnect;
      }),
  },
  {
    id: "editText",
    label: "Edit the text of the selected shape or text",
    section: "Edit",
    keys: "Enter",
    enabled: (s) => editable(s) && selSize(s.sel) === 1 && (s.sel.shapes.length === 1 || s.sel.texts.length === 1),
    run: (ui, s) => {
      const eng = ui.engine.current;
      if (s.sel.shapes.length === 1) eng?.editShapeText(s.sel.shapes[0]);
      else if (s.sel.texts.length === 1) eng?.editFreeText(s.sel.texts[0]);
    },
  },
  { id: "tool-pan", label: "Pan tool", section: "Tools", keys: "H", run: (_, s) => s.setTool("pan") },
  {
    id: "tool-comment",
    label: "Comment tool",
    section: "Tools",
    keys: "C",
    enabled: (s) => !!s.version?.canComment,
    run: (_, s) => {
      // commenting shows the comments again (a new pin would otherwise be invisible)
      if (s.commentsHidden) setCommentsHidden(false);
      s.setTool("comment");
    },
  },
  { id: "convertLines", label: "Convert selected lines to wires", section: "Tools", enabled: (s) => editable(s) && selLines(s).length > 0, run: (ui, s) => convertLines(ui, s, selLines(s).map((x) => x.id)) },
  {
    id: "convertPageLines",
    label: "Convert all drawn lines on this page to wires",
    section: "Page",
    enabled: (s) => editable(s) && s.page().shapes.some(isOpenPath),
    run: (ui, s) => convertLines(ui, s, s.page().shapes.filter(isOpenPath).map((x) => x.id)),
  },
  { id: "connect", label: "Connect pins…", section: "Tools", keys: "⇧W", enabled: editable, run: (ui) => ui.openDialog("connect") },
  { id: "block", label: "Create reusable block from selection…", section: "Tools", enabled: (s) => editable(s) && hasEls(s), run: (ui) => ui.openDialog("block") },
  { id: "createElement", label: "Create element from selection…", section: "Tools", enabled: (s) => hasEls(s), run: (ui) => ui.openDialog("createElement") },
  { id: "followLabel", label: "Go to other occurrence of label", section: "View", keys: "L", enabled: (s) => s.sel.elements.length + s.sel.wires.length > 0, run: (ui) => void ui.engine.current?.followSelection() },
  { id: "navBack", label: "Go back", section: "View", keys: "⌘[", enabled: () => true, run: (ui) => void ui.engine.current?.goBack() },
  { id: "fit", label: "Zoom to fit", section: "View", keys: "F", run: (ui) => ui.engine.current?.fit() },
  { id: "fitPage", label: "Zoom to page", section: "View", keys: "⇧F", run: (ui) => ui.engine.current?.fitPage() },
  { id: "zoomSel", label: "Zoom to selection", section: "View", keys: "Z", enabled: hasSel, run: (ui) => ui.engine.current?.zoomToSelection() },
  {
    id: "zoomNet",
    label: "Zoom to connected net",
    section: "View",
    enabled: hasSel,
    run: (ui) => {
      ui.engine.current?.selectNet();
      ui.engine.current?.zoomToSelection();
    },
  },
  { id: "zoom100", label: "Zoom to 100%", section: "View", keys: "0", run: (ui) => ui.engine.current?.zoomTo100() },
  { id: "zoomIn", label: "Zoom in", section: "View", keys: "+", run: (ui) => ui.engine.current?.zoomAt(1.25) },
  { id: "zoomOut", label: "Zoom out", section: "View", keys: "−", run: (ui) => ui.engine.current?.zoomAt(0.8) },
  { id: "grid", label: "Toggle grid", section: "View", keys: "G", run: (_, s) => s.set("gridVisible", !s.gridVisible) },
  {
    id: "toggleComments",
    label: "Hide / show comments on the drawing",
    section: "View",
    keys: "⇧C",
    run: (ui, s) => {
      setCommentsHidden(!s.commentsHidden);
      ui.toast(s.commentsHidden ? "Comments shown on the drawing" : "Comments hidden on the drawing — ⇧C shows them again");
    },
  },
  {
    id: "addPage",
    label: "Add page",
    section: "Page",
    enabled: editable,
    run: (_, s) => {
      const id = uid();
      s.apply("Add page", (d) => {
        const p = newPage(d.pages.length, `Page ${d.pages.length + 1}`);
        p.id = id;
        const cur = d.pages.find((x) => x.id === s.pageId);
        if (cur) (p.border = { ...cur.border }), (p.titleBlock = { ...cur.titleBlock, fields: { ...cur.titleBlock.fields, title: p.title } });
        d.pages.push(p);
      });
      s.setPage(id);
    },
  },
  ...(["cover", "contents"] as const).map(
    (kind): Command => ({
      id: kind === "cover" ? "insertCover" : "insertContents",
      label: kind === "cover" ? "Insert cover sheet (project data, manufacturer, revisions)" : "Insert table of contents",
      section: "Page",
      enabled: editable,
      run: (_, s) => {
        const id = uid();
        s.apply(kind === "cover" ? "Insert cover sheet" : "Insert table of contents", (d) => {
          const title = kind === "cover" ? "Cover sheet" : "Table of contents";
          const p = newPage(0, title);
          p.id = id;
          p.kind = kind;
          if (kind === "cover") p.cover = newCover();
          const ref = [...d.pages].sort((a, b) => a.order - b.order)[0];
          if (ref) (p.border = { ...ref.border }), (p.titleBlock = { ...ref.titleBlock, fields: { ...ref.titleBlock.fields, title } });
          // cover first, contents right after the cover
          const sorted = [...d.pages].sort((a, b) => a.order - b.order);
          const at = kind === "cover" ? 0 : sorted.findIndex((x) => x.kind !== "cover");
          sorted.splice(at < 0 ? sorted.length : at, 0, p);
          sorted.forEach((x, i) => (x.order = i));
          d.pages.push(p);
        });
        s.setPage(id);
      },
    }),
  ),
  { id: "pageSettings", label: "Page settings…", section: "Page", run: (ui) => ui.openDialog("page") },
  { id: "titleBlockEditor", label: "Edit title block template…", section: "Page", run: (ui) => ui.openDialog("titleBlock") },
  { id: "styles", label: "Global styles…", section: "Project", keys: "⌘⇧S", run: (ui) => ui.openDialog("styles") },
  { id: "numbering", label: "Automatic numbering…", section: "Project", run: (ui) => ui.openDialog("numbering") },
  { id: "wireNumbers", label: "Wire numbering… (automatic wire labels by supply)", section: "Project", keys: "⌘⇧L", run: (ui) => ui.openDialog("wireNumbers") },
  { id: "wireLabels", label: "Print wire labels… (harness markers, Brother P-touch, PDF)", section: "Project", run: (ui, s) => ui.openDialog("wireLabels", { scope: s.sel.wires.length ? "selection" : "all" }) },
  {
    id: "wireNumbersNew",
    label: "Number new wires",
    section: "Project",
    enabled: editable,
    run: (ui, s) => {
      if (!s.doc.wireNumbering) return ui.openDialog("wireNumbers");
      const p = planWireNumbers(s.doc, { mode: "new" });
      if (!p.changes.length) return ui.toast("Every wire already has its number");
      s.apply(`Number ${p.changes.length} wire${p.changes.length === 1 ? "" : "s"}`, (d) => applyWireNumbers(d, p));
      ui.toast(`${p.changes.length} wire number${p.changes.length === 1 ? "" : "s"} assigned`, { undo: true });
    },
  },
  {
    id: "lockWireNumbers",
    label: "Lock / unlock wire numbers of the selection",
    section: "Edit",
    enabled: (s) => editable(s) && s.sel.wires.length > 0,
    run: (ui, s) => {
      const ids = new Set(s.sel.wires);
      const lock = s.page().wires.some((w) => ids.has(w.id) && !w.labelLocked);
      s.apply(lock ? "Lock wire numbers" : "Unlock wire numbers", (d) => {
        for (const w of getPage(d, s.pageId).wires) if (ids.has(w.id)) w.labelLocked = lock || undefined;
      });
      ui.toast(`${ids.size} wire number${ids.size === 1 ? "" : "s"} ${lock ? "locked" : "unlocked"}`);
    },
  },
  {
    id: "closeRefGaps",
    label: "Close gaps in references (K1, K2, K4 → K1, K2, K3)",
    section: "Project",
    enabled: editable,
    run: (ui, s) => {
      const ch = planCloseGaps(s.doc);
      const n = new Set(ch.map((c) => c.from)).size;
      if (!n) return ui.toast("References have no gaps");
      s.apply(`Close gaps in ${n} reference${n === 1 ? "" : "s"}`, (d) => applyRefChanges(d, ch));
      ui.toast(`${n} reference${n === 1 ? "" : "s"} renumbered`, { undo: true });
    },
  },
  {
    id: "linkReports",
    label: "Link off-page arrows (folio reports) with the same reference",
    section: "Project",
    enabled: editable,
    run: (ui, s) => {
      let n = 0;
      s.apply("Link folio reports", (d) => void (n = autoLinkReports(d)));
      ui.toast(n ? `${n} arrow pair${n === 1 ? "" : "s"} linked` : "No unlinked going / coming arrows share a reference", n ? { undo: true } : undefined);
    },
  },
  { id: "wiring", label: "Wiring & cables… (colors, cross-sections, cables)", section: "Project", run: (ui) => ui.openDialog("wiring") },
  {
    id: "terminalDiagrams",
    label: "Terminal diagram sheets (all strips, generated from the schematic)",
    section: "Page",
    enabled: editable,
    run: (ui, s) => {
      const tags = collectStrips(s.doc).map((v) => v.tag).filter(Boolean);
      if (!tags.length) return ui.toast("No terminal strips yet — give terminals references like X1:1, or create a strip in Terminal strips…");
      let first = "";
      let n = 0;
      s.apply("Terminal diagram sheets", (d) => {
        let after = s.pageId;
        for (const t of tags) {
          const ids = insertTerminalDiagram(d, t, { afterPageId: after, newPage });
          first ||= ids[0];
          after = ids[ids.length - 1] ?? after;
          n += ids.length;
        }
      });
      if (first) s.setPage(first);
      ui.toast(`${tags.length} strip${tags.length === 1 ? "" : "s"} on ${n} terminal diagram sheet${n === 1 ? "" : "s"}`, { undo: true });
    },
  },
  { id: "harness", label: "Harness build pack… (wire lengths, cut list, connector tables, terminations)", section: "Project", run: (ui) => ui.openDialog("harness") },
  { id: "loads", label: "Loads and voltage drop… (fuses, converters, consumers)", section: "Project", run: (ui) => ui.openDialog("loads") },
  { id: "matchParts", label: "Match parts with the parts list…", section: "Project", run: (ui) => ui.openDialog("matchParts") },
  { id: "merge", label: "Bring changes from another version… (main line ↔ variant)", section: "Project", enabled: (s) => editable(s) && !!s.version, run: (ui) => ui.openDialog("merge") },
  { id: "terminals", label: "Terminal strips… (order, numbers, bridges, terminal plan)", section: "Project", run: (ui) => ui.openDialog("terminals") },
  { id: "projectProps", label: "Project properties…", section: "Project", run: (ui) => ui.openDialog("projectProps") },
  { id: "export", label: "Export…", section: "Project", keys: "⌘E", enabled: (s) => s.version?.canExport ?? true, run: (ui) => ui.openDialog("export") },
  { id: "bom", label: "Bill of materials… (parts list, Excel / CSV / PDF)", section: "Project", enabled: (s) => s.version?.canExport ?? true, run: (ui) => ui.openDialog("export", { format: "bom" }) },
  { id: "compat", label: "File compatibility report", section: "Project", run: (ui) => ui.openDialog("compat") },
  { id: "save", label: "Save now", section: "Project", keys: "⌘S", enabled: editable, run: (ui) => ui.saveNow() },
  { id: "validate", label: "Run checks", section: "Review", run: (_, s) => s.set("panels", { ...s.panels, right: "validate" }) },
  { id: "compare", label: "Compare with another version…", section: "Review", run: (ui) => ui.openDialog("compare") },
  { id: "newVersion", label: "Start new version…", section: "Review", run: (ui) => ui.openDialog("newVersion") },
  { id: "submit", label: "Submit for review…", section: "Review", enabled: editable, run: (ui) => ui.openDialog("submit") },
  { id: "shortcuts", label: "Keyboard shortcuts", section: "Help", keys: "?", run: (ui) => ui.openDialog("shortcuts") },
];

function straighten(ui: EditorUI, s: EditorStore, move: string[], wires?: string[]) {
  let r: StraightenResult | null = null;
  // wires picked on their own may also take a route with fewer bends
  s.apply("Straighten wires", (d) => void (r = straightenWires(d, getPage(d, s.pageId), { move, wires, reroute: !!wires?.length })));
  const res = r as StraightenResult | null;
  if (!res) return;
  const name = (id: string) => s.page().elements.find((e) => e.id === id)?.info.label || "a component";
  const parts = [
    `${res.straight.length} wire${res.straight.length === 1 ? "" : "s"} straight`,
    res.moved.length ? `${res.moved.length} component${res.moved.length === 1 ? "" : "s"} lined up` : "",
    res.resized.length ? `${res.resized.map((x) => `${name(x.id)} ${x.from} → ${x.to} %`).join(", ")} (pins onto the grid)` : "",
    res.rerouted.length ? `${res.rerouted.length} rerouted with fewer bends` : "",
    res.blocked.length ? `${res.blocked.length} left bent (a straight line would cross a symbol)` : "",
  ].filter(Boolean);
  const hint = !res.moved.length && !move.length ? " — select the components that may move to line them up" : res.offGrid.length ? ` — ${res.offGrid.map((x) => name(x.id)).join(", ")}: pins off the grid at ${Math.round(res.offGrid[0].scale * 100)} %` : "";
  ui.toast(parts.join(" · ") + hint, { undo: true });
}

export function runCommand(id: string, ui: EditorUI) {
  const c = COMMANDS.find((x) => x.id === id);
  const s = useEditor.getState();
  if (!c || (c.enabled && !c.enabled(s))) return false;
  void c.run(ui, s);
  return true;
}

/** two or more things to line up — or, aligning to a component, that component and at least one other */
function alignable(s: EditorStore) {
  if (!editable(s)) return false;
  const n = arrangeCount(s.page(), s.sel);
  if (s.alignTo === "component" && s.sel.elements.length > 0) return n - (s.page().elements.some((e) => e.id === s.sel.elements[0] && !e.locked) ? 1 : 0) > 0;
  return n > 1;
}

function alignSel(d: import("@/core/model").Doc, s: EditorStore, a: AlignMode) {
  const p = getPage(d, s.pageId);
  const items = arrangeItems(d, p, s.sel, docStyles(d), measureText);
  // "component": the first selected component is the anchor; with none selected, the selection is
  alignItems(d, p, items, a, s.alignTo === "component" ? referenceItem(d, p, s.sel) : null);
}

/** Equal gaps between the selected things, or exactly `gap` drawing units when given. */
export function distribute(d: import("@/core/model").Doc, s: EditorStore, axis: Axis, gap?: number) {
  const p = getPage(d, s.pageId);
  distributeItems(d, p, arrangeItems(d, p, s.sel, docStyles(d), measureText), axis, gap);
}
