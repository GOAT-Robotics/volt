/** Harness build pack as A4 landscape tables (same look as the bill of materials). */
import type { PDFDocument, PDFFont, PDFPage } from "pdf-lib";
import { harnessGaps, harnessTables, type Harness } from "../harness";
import { appendTable, numberPages } from "./bom-pdf";

export function appendHarnessPages(pdf: PDFDocument, fonts: { regular: PDFFont; bold: PDFFont }, h: Harness, meta: { title: string; subtitle?: string }, o: { spare?: number } = {}) {
  const pages: PDFPage[] = [];
  const gaps = harnessGaps(h).join(" · ");
  for (const t of harnessTables(h, o)) {
    if (!t.rows.length && t.id !== "wires") continue;
    const num = new Set(["Length mm", "Pieces", "Total m", "Quantity", "Cores", "Used", "Length m", "No length"]);
    appendTable(pdf, fonts, `${t.title} — ${meta.title}`, [meta.subtitle, t.id === "wires" || t.id === "cut" ? gaps : ""].filter(Boolean).join(" · "), t.header.map((label, i) => ({ label, w: t.widths[i], right: num.has(label) || label.startsWith("With ") })), t.rows.map((r) => r.map(String)), pages);
  }
  numberPages(pages, fonts);
}
