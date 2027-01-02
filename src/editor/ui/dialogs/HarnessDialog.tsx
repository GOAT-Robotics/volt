"use client";
/** Harness build pack: lengths typed in one place, and what the workshop needs as Excel or PDF. */
import { useMemo, useState } from "react";
import { FileDown, FileSpreadsheet, Loader2, MapPin } from "lucide-react";
import { useEditor } from "../../store";
import { showOnDrawing, useParts } from "../../data";
import { useEditorUI } from "../context";
import { Commit } from "../Inspector";
import { Swatch } from "../Conductor";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { Checkbox, Table, TabsContent, TabsList, TabsRoot, TabsTrigger } from "@/components/ui/misc";
import { buildHarness, formatLength, harnessGaps, harnessXlsx, normLength, setWireLengths, type HarnessWire } from "@/core/harness";
import { appendHarnessPages } from "@/core/render/harness-pdf";
import { cn, downloadBlob } from "@/lib/utils";

const PAGE = 200;
const numeric = "!text-right tabular";

export function HarnessDialog({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const v = useEditor((s) => s.version);
  const editable = !v || v.editable;
  const ui = useEditorUI();
  const { index } = useParts();
  const h = useMemo(() => buildHarness(doc, { parts: index }), [doc, index]);
  const gaps = harnessGaps(h);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState(false);
  const [kind, setKind] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState("");
  const [spare, setSpare] = useState("10");
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  const kinds = useMemo(() => [...new Set(h.wires.map((w) => `${w.color || "no colour"} ${w.section || "no size"}`))].sort(), [h]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return h.wires.filter((w) => (!only || w.length === null) && (!kind || `${w.color || "no colour"} ${w.section || "no size"}` === kind) && (!t || `${w.number} ${w.a.address} ${w.b.address} ${w.cable}`.toLowerCase().includes(t)));
  }, [h, q, only, kind]);
  const chosen = shown.filter((w) => picked.has(w.id));

  const setLength = (wires: HarnessWire[], text: string): boolean => {
    const next = text.trim() ? normLength(text) : undefined;
    if (text.trim() && !next) {
      ui.toast(`“${text}” is not a length — write 850 mm or 1.2 m`, { tone: "error" });
      return false;
    }
    return useEditor.getState().apply(wires.length > 1 ? "Wire lengths" : "Wire length", (d) => void setWireLengths(d, new Map(wires.map((w) => [w.id, next]))));
  };
  const pct = Math.min(100, Math.max(0, Number(spare.replace(",", ".")) || 0));
  const meta = { title: v ? `${v.projectName} v${v.label}` : doc.meta.title, subtitle: `${v ? `${v.status.replace(/_/g, " ").toLowerCase()} · ` : ""}${new Date().toISOString().slice(0, 10)}` };
  const file = `${(v?.projectName ?? doc.meta.title).replace(/[^\w.-]+/g, "_")}_v${v?.label ?? ""}_harness`;
  const save = async (as: "xlsx" | "pdf") => {
    setBusy(true);
    try {
      if (as === "xlsx") downloadBlob(new Blob([harnessXlsx(h, meta, { spare: pct }) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${file}.xlsx`);
      else {
        const [{ PDFDocument }, { embedSans }] = await Promise.all([import("pdf-lib"), import("@/core/render/pdf-fonts")]);
        const pdf = await PDFDocument.create();
        pdf.setTitle(`Harness build pack — ${meta.title}`);
        pdf.setCreator("Volt");
        appendHarnessPages(pdf, await embedSans(pdf), h, meta, { spare: pct });
        downloadBlob(new Blob([(await pdf.save()) as BlobPart], { type: "application/pdf" }), `${file}.pdf`);
      }
      if (v) fetch(`/api/versions/${v.versionId}/export-log`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: `harness ${as}`, pages: 0, markup: false }) }).catch(() => {});
      ui.toast("Harness build pack ready");
    } catch (e) {
      ui.toast(`Export failed: ${(e as Error).message}`, { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Harness build pack" description="The wires as they are cut: a wire drawn over several sheets is one wire here." wide="xl">
        {gaps.length > 0 && <p className="mb-2 rounded-md border border-warning/25 bg-warning-soft px-2.5 py-1.5 text-2xs text-warning">{gaps.join(" · ")}.</p>}
        <TabsRoot defaultValue="wires">
          <TabsList>
            <TabsTrigger value="wires">Wires ({h.wires.length})</TabsTrigger>
            <TabsTrigger value="cut">Cut list</TabsTrigger>
            <TabsTrigger value="connectors">Connectors ({h.connectors.length})</TabsTrigger>
            <TabsTrigger value="terminations">Terminations</TabsTrigger>
          </TabsList>

          <TabsContent value="wires" className="space-y-2 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Wire, component or cable" className="w-48" aria-label="Find wires" />
              <NativeSelect value={kind} onChange={(e) => setKind(e.target.value)} className="w-40" aria-label="Colour and size">
                <option value="">Every colour and size</option>
                {kinds.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </NativeSelect>
              <label className="flex items-center gap-1.5 text-xs">
                <Checkbox checked={only} onCheckedChange={(x) => setOnly(!!x)} /> Without a length
              </label>
              {editable && chosen.length > 0 && (
                <form
                  className="ml-auto flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!setLength(chosen, bulk)) return;
                    setPicked(new Set());
                    setBulk("");
                  }}
                >
                  <Input value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder="e.g. 850 mm" className="w-28" aria-label="Length for the ticked wires" />
                  <Button size="sm" variant="secondary" type="submit">
                    Set for {chosen.length}
                  </Button>
                </form>
              )}
            </div>
            <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
              <Table className="[&_td]:h-8 [&_td]:px-2 [&_th]:px-2">
                <thead className="sticky top-0 z-10 bg-panel">
                  <tr>
                    {editable && (
                      <th className="w-6">
                        <Checkbox checked={shown.length > 0 && chosen.length === shown.length} onCheckedChange={(x) => setPicked(x ? new Set(shown.map((w) => w.id)) : new Set())} aria-label="Tick every wire shown" />
                      </th>
                    )}
                    <th>Wire</th>
                    <th>From</th>
                    <th>To</th>
                    <th>Colour, size</th>
                    <th>Cable</th>
                    <th className="w-28">Length</th>
                    <th aria-label="Show" />
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, limit).map((w) => (
                    <tr key={w.id}>
                      {editable && (
                        <td>
                          <Checkbox
                            checked={picked.has(w.id)}
                            onCheckedChange={(x) => {
                              const n = new Set(picked);
                              if (x) n.add(w.id);
                              else n.delete(w.id);
                              setPicked(n);
                            }}
                            aria-label={`Tick wire ${w.number || w.a.address}`}
                          />
                        </td>
                      )}
                      <td className="font-mono">{w.number || <span className="font-sans text-warning">none</span>}</td>
                      <End e={w.a} />
                      <End e={w.b} />
                      <td className="whitespace-nowrap">
                        <span className="flex items-center gap-1.5">
                          <Swatch code={w.color} /> {[w.color, w.section].filter(Boolean).join(" ") || "—"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">{w.cable ? `${w.cable}${w.core ? `:${w.core}` : ""}` : ""}</td>
                      <td>
                        <Commit value={w.lengthFrom === "wire" && w.length !== null ? formatLength(w.length) : ""} placeholder={w.lengthFrom === "cable" && w.length !== null ? `${formatLength(w.length)} (cable)` : "—"} disabled={!editable} onCommit={(t) => setLength([w], t)} aria-label={`Length of wire ${w.number || `${w.a.address} to ${w.b.address}`}`} />
                      </td>
                      <td>
                        <Button size="icon-sm" variant="ghost" aria-label="Show on the drawing" title="Show on the drawing" onClick={() => (onClose(), showOnDrawing(ui, w.wireIds))}>
                          <MapPin />
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={8} className="text-center text-subtle">
                        {only && h.missingLength === 0 ? "Every wire has a length." : "No wires match."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
              {shown.length > limit && (
                <div className="p-2 text-center">
                  <Button size="xs" variant="ghost" onClick={() => setLimit(limit + PAGE)}>
                    Show {Math.min(PAGE, shown.length - limit)} more of {shown.length - limit}
                  </Button>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="cut" className="pt-3">
            <div className="max-h-[56vh] overflow-auto rounded-md border border-border">
              <Table>
                <thead className="sticky top-0 bg-panel">
                  <tr>
                    <th>Colour, size</th>
                    <th className={numeric}>Pieces</th>
                    <th className={numeric}>Total</th>
                    <th className={numeric}>With {pct} % spare</th>
                    <th className={numeric}>Without a length</th>
                  </tr>
                </thead>
                <tbody>
                  {h.cut.map((l) => (
                    <tr key={`${l.color}|${l.section}`}>
                      <td>
                        <span className="flex items-center gap-1.5">
                          <Swatch code={l.color} /> {[l.color, l.section].filter(Boolean).join(" ") || "No colour or size"}
                        </span>
                      </td>
                      <td className={numeric}>{l.count}</td>
                      <td className={numeric}>{l.total ? `${l.missing ? "at least " : ""}${l.total} m` : "—"}</td>
                      <td className={numeric}>{l.total ? `${Math.round(l.total * (1 + pct / 100) * 100) / 100} m` : "—"}</td>
                      <td className={cn(numeric, l.missing && "text-warning")}>{l.missing || ""}</td>
                    </tr>
                  ))}
                  {h.cables.map((c) => (
                    <tr key={c.tag}>
                      <td>
                        Cable {c.tag} <span className="text-muted">{c.type}</span>
                      </td>
                      <td className={numeric}>1</td>
                      <td className={numeric}>{c.length !== null ? `${c.length} m` : "—"}</td>
                      <td />
                      <td className={cn(numeric, c.length === null && "text-warning")}>{c.length === null ? 1 : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <p className="pt-2 text-2xs text-subtle">The files list every piece with its length, longest first. Cable lengths are set in Wiring &amp; cables.</p>
          </TabsContent>

          <TabsContent value="connectors" className="max-h-[60vh] space-y-3 overflow-auto pt-3">
            {h.connectors.map((c) => (
              <section key={c.ref} className="rounded-md border border-border">
                <h3 className="flex flex-wrap items-baseline gap-x-2 border-b border-border bg-panel-2 px-2 py-1.5 text-xs">
                  <b>{c.ref}</b> <span>{c.name}</span> <span className="text-2xs text-muted">{[c.partNumber, c.mate && `mates with ${c.mate}`].filter(Boolean).join(" · ")}</span>
                </h3>
                <Table className="[&_td]:h-7 [&_td]:px-2 [&_th]:px-2">
                  <thead>
                    <tr>
                      <th>Pin</th>
                      <th>Signal</th>
                      <th>Wire</th>
                      <th>Colour, size</th>
                      <th>Goes to</th>
                      <th>Contact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.rows.map((r, i) => (
                      <tr key={i}>
                        <td className="tabular">
                          {r.pin}
                          {r.side && <span className="text-subtle"> side {r.side}</span>}
                        </td>
                        <td>{r.signal}</td>
                        <td className="font-mono">{r.wire}</td>
                        <td>{[r.color, r.section].filter(Boolean).join(" ")}</td>
                        <td>{r.to || <span className="text-subtle">free</span>}</td>
                        <td className="text-muted">{r.termination}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </section>
            ))}
            {!h.connectors.length && <p className="text-xs text-subtle">No connectors with wires in this drawing.</p>}
          </TabsContent>

          <TabsContent value="terminations" className="pt-3">
            <div className="max-h-[56vh] overflow-auto rounded-md border border-border">
              <Table>
                <thead>
                  <tr>
                    <th>What goes on the wire end</th>
                    <th className={numeric}>Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {h.terminations.map((t) => (
                    <tr key={t.what}>
                      <td>{t.what}</td>
                      <td className={numeric}>{t.count}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <p className="pt-2 text-2xs text-subtle">Volt assumes a crimp contact at connectors and a ferrule elsewhere. Give a component its own under Properties → Wire ends, or a part in the parts list.</p>
          </TabsContent>
        </TabsRoot>
        <DialogFooter className="justify-between">
          <label className="flex items-center gap-1.5 text-xs text-muted">
            Spare for cutting
            <Input value={spare} onChange={(e) => setSpare(e.target.value)} className="w-14 text-right" inputMode="decimal" aria-label="Spare in percent" /> %
          </label>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={busy || !h.wires.length} onClick={() => save("pdf")}>
              {busy ? <Loader2 className="animate-spin" /> : <FileDown />} PDF
            </Button>
            <Button variant="primary" disabled={busy || !h.wires.length} onClick={() => save("xlsx")}>
              {busy ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} Excel
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function End({ e }: { e: HarnessWire["a"] }) {
  return (
    <td title={[e.termination, e.sharedWith ? `${e.sharedWith + 1} wires on this terminal` : ""].filter(Boolean).join(" · ") || undefined} className={e.kind === "open" ? "text-warning" : undefined}>
      {e.address}
      {e.sharedWith > 0 && <span className="text-2xs text-subtle"> +{e.sharedWith}</span>}
    </td>
  );
}
