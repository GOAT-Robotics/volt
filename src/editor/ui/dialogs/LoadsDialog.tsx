"use client";
/** Loads and voltage drop: what each consumer draws, and what that means for fuses, converters and wires. */
import { useMemo, useState } from "react";
import { MapPin, Wand2 } from "lucide-react";
import { useEditor } from "../../store";
import { showOnDrawing, useParts } from "../../data";
import { useEditorUI } from "../context";
import { Commit } from "../Inspector";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Table, TabsContent, TabsList, TabsRoot, TabsTrigger } from "@/components/ui/misc";
import { DEFAULT_LOADS, fmtA, LOAD_FIELD, loadReport, parseLoad, type LoadSettings } from "@/core/loads";
import { naturalCompare } from "@/core/bom";
import { cn } from "@/lib/utils";

const numeric = "!text-right tabular";
const FROM = { field: "", part: "parts list", converter: "its consumers" } as const;

export function LoadsDialog({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const editable = useEditor((s) => !s.version || s.version.editable);
  const ui = useEditorUI();
  const { index } = useParts();
  const r = useMemo(() => loadReport(doc, { parts: index }), [doc, index]);
  const [only, setOnly] = useState(false);
  // by reference, so that a row stays where it is while its current is typed
  const consumers = useMemo(() => [...r.consumers].sort((a, b) => naturalCompare(a.ref, b.ref)), [r]);
  const missing = r.consumers.filter((c) => c.amps === null);
  const offers = missing.filter((c) => c.suggestion);
  const show = (id: string, wires: string[] = []) => (onClose(), showOnDrawing(ui, wires.length ? wires : [id]));

  const setLoads = (values: Map<string, string>) =>
    useEditor.getState().apply("Load current", (d) => {
      for (const p of d.pages)
        for (const e of p.elements) {
          const v = values.get(e.id);
          if (v === undefined) continue;
          if (v) e.info[LOAD_FIELD] = v;
          else delete e.info[LOAD_FIELD];
        }
    });
  const setLimit = (k: keyof LoadSettings, v: string) => {
    const n = Number(v.replace(",", "."));
    useEditor.getState().apply("Load check limits", (d) => {
      const next = { ...(d.loads ?? {}) };
      if (v.trim() && n > 0 && n <= 100) next[k] = n;
      else delete next[k];
      d.loads = Object.keys(next).length ? next : undefined;
    });
  };
  const tone = (share: number) => (share > 100 ? "text-danger font-medium" : share > r.settings.headroom ? "text-warning font-medium" : "");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Loads and voltage drop" description="Volt follows each supply through closed contacts, fuses, terminals and connectors and adds up what the consumers draw." wide="xl">
        {(missing.length > 0 || r.notes.length > 0) && (
          <div className="mb-2 space-y-1 rounded-md border border-warning/25 bg-warning-soft px-2.5 py-1.5 text-2xs text-warning">
            {missing.length > 0 && (
              <p>
                {missing.length} of {r.consumers.length} consumers have no current, so sums are lower limits.
              </p>
            )}
            {r.notes.map((n) => (
              <p key={n}>{n}.</p>
            ))}
          </div>
        )}
        <TabsRoot defaultValue="consumers">
          <TabsList>
            <TabsTrigger value="consumers">Consumers ({r.consumers.length})</TabsTrigger>
            <TabsTrigger value="fuses">Fuses and converters ({r.protections.length})</TabsTrigger>
            <TabsTrigger value="drop">Voltage drop ({r.drops.length})</TabsTrigger>
            <TabsTrigger value="limits">Limits</TabsTrigger>
          </TabsList>

          <TabsContent value="consumers" className="space-y-2 pt-3">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs">
                <Checkbox checked={only} onCheckedChange={(x) => setOnly(!!x)} /> Without a current
              </label>
              {editable && offers.length > 0 && (
                <Button size="sm" variant="secondary" className="ml-auto" title="A rating is the most a device may draw. Check the values that matter." onClick={() => setLoads(new Map(offers.map((c) => [c.id, c.suggestion!.text])))}>
                  <Wand2 /> Take {offers.length} from ratings
                </Button>
              )}
            </div>
            <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
              <Table className="[&_td]:h-8 [&_td]:px-2 [&_th]:px-2">
                <thead className="sticky top-0 z-10 bg-panel">
                  <tr>
                    <th>Component</th>
                    <th>Supply</th>
                    <th className="w-36">Draws</th>
                    <th className={numeric}>Current</th>
                    <th>From</th>
                    <th aria-label="Show" />
                  </tr>
                </thead>
                <tbody>
                  {consumers
                    .filter((c) => !only || c.amps === null)
                    .map((c) => (
                      <tr key={c.id}>
                        <td className="max-w-72 truncate" title={c.name}>
                          <b className="font-medium">{c.ref}</b> {c.name !== c.ref && <span className="text-muted">{c.name}</span>}
                        </td>
                        <td className="whitespace-nowrap">{c.source ? `${c.source}${c.volts ? `, ${c.volts} V` : ""}` : <span className="text-subtle">not reached</span>}</td>
                        <td>
                          <Commit
                            value={c.text}
                            placeholder={c.suggestion ? `${c.suggestion.text} (rating)` : "e.g. 3.5 A"}
                            disabled={!editable}
                            onCommit={(t) => {
                              if (t.trim() && parseLoad(t, c.volts ?? 24) === null) {
                                ui.toast(`“${t}” is not a current — write 3.5 A, 500 mA or 84 W`, { tone: "error" });
                                return false;
                              }
                              return setLoads(new Map([[c.id, t.trim()]]));
                            }}
                            aria-label={`Current ${c.ref} draws`}
                          />
                        </td>
                        <td className={numeric}>{c.amps === null ? "—" : fmtA(c.amps)}</td>
                        <td className="text-2xs text-muted">{c.from ? FROM[c.from] : ""}</td>
                        <td>
                          <Show onClick={() => show(c.id)} />
                        </td>
                      </tr>
                    ))}
                  {!r.consumers.length && (
                    <tr>
                      <td colSpan={6} className="text-center text-subtle">
                        No consumers found: Volt recognises them by their supply terminals (+24V, 0V, DC+, A1/A2 …).
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
          </TabsContent>

          <TabsContent value="fuses" className="pt-3">
            <div className="max-h-[56vh] overflow-auto rounded-md border border-border">
              <Table>
                <thead className="sticky top-0 bg-panel">
                  <tr>
                    <th>Device</th>
                    <th className={numeric}>Rating</th>
                    <th className={numeric}>Carries</th>
                    <th className={numeric}>Load</th>
                    <th>Behind it</th>
                    <th aria-label="Show" />
                  </tr>
                </thead>
                <tbody>
                  {r.protections.map((p) => {
                    // nothing typed yet: "0 A" would read as a result
                    const known = p.amps > 0 || !p.unknown.length;
                    const share = p.rated && known ? (p.amps / p.rated) * 100 : null;
                    return (
                      <tr key={`${p.kind}/${p.id}/${p.amps}`}>
                        <td>
                          <b className="font-medium">{p.ref}</b> <span className="text-muted">{p.kind === "converter" ? "converter" : ""}</span>
                        </td>
                        <td className={numeric}>{p.rated ? `${p.rated} A` : <span className="text-warning">not known</span>}</td>
                        <td className={numeric}>
                          {!known ? "—" : `${p.unknown.length ? "at least " : ""}${fmtA(p.amps)}`}
                        </td>
                        <td className={cn(numeric, share !== null && tone(share))}>{share === null ? "" : `${Math.round(share)} %`}</td>
                        <td className="max-w-80 truncate text-muted" title={p.consumers.join(", ")}>
                          {p.consumers.join(", ")}
                        </td>
                        <td>
                          <Show onClick={() => show(p.id)} />
                        </td>
                      </tr>
                    );
                  })}
                  {!r.protections.length && (
                    <tr>
                      <td colSpan={6} className="text-center text-subtle">
                        No fuse, breaker or converter with consumers behind it.
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
          </TabsContent>

          <TabsContent value="drop" className="pt-3">
            <div className="max-h-[56vh] overflow-auto rounded-md border border-border">
              <Table>
                <thead className="sticky top-0 bg-panel">
                  <tr>
                    <th>From, to</th>
                    <th className={numeric}>Current</th>
                    <th className={numeric}>Drop</th>
                    <th className={numeric}>Of supply</th>
                    <th>Not counted</th>
                    <th aria-label="Show" />
                  </tr>
                </thead>
                <tbody>
                  {r.drops.map((d) => (
                    <tr key={d.id}>
                      <td>
                        {d.source} → <b className="font-medium">{d.ref}</b>
                      </td>
                      <td className={numeric}>{fmtA(d.amps)}</td>
                      <td className={numeric}>
                        {d.missing && !d.drop ? "—" : `${d.missing ? "at least " : ""}${d.drop} V`}
                      </td>
                      <td className={cn(numeric, (d.percent ?? 0) > r.settings.maxDrop && "font-medium text-warning")}>{d.percent !== null && !(d.missing && !d.drop) ? `${d.percent} %` : ""}</td>
                      <td className="text-2xs text-muted">{[d.missing ? `${d.missing} wire${d.missing === 1 ? "" : "s"} without length or size` : "", d.mirrored ? "return path not found, counted like the way there" : ""].filter(Boolean).join("; ")}</td>
                      <td>
                        <Show onClick={() => show(d.id, d.wires)} />
                      </td>
                    </tr>
                  ))}
                  {!r.drops.length && (
                    <tr>
                      <td colSpan={6} className="text-center text-subtle">
                        Give consumers a current and wires a length to see the voltage drop.
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
          </TabsContent>

          <TabsContent value="limits" className="space-y-3 pt-3">
            <Limit label="Largest voltage drop" unit="%" value={doc.loads?.maxDrop} fallback={DEFAULT_LOADS.maxDrop} hint="From the supply to the consumer and back (IEC 60204-1 12.5: 5 %)." disabled={!editable} onChange={(v) => setLimit("maxDrop", v)} />
            <Limit label="Warn above" unit="% of the rating" value={doc.loads?.headroom} fallback={DEFAULT_LOADS.headroom} hint="For fuses, breakers and converters. Above 100 % is always an error." disabled={!editable} onChange={(v) => setLimit("headroom", v)} />
            <Limit label="Converter efficiency" unit="%" value={doc.loads?.efficiency} fallback={DEFAULT_LOADS.efficiency} hint="For the current a converter draws at its input. A current typed for the converter wins." disabled={!editable} onChange={(v) => setLimit("efficiency", v)} />
          </TabsContent>
        </TabsRoot>
        <DialogFooter className="justify-between">
          <p className="text-2xs text-subtle">Copper at operating temperature, every contact closed, all consumers on at once. Findings appear under Checks.</p>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const Show = ({ onClick }: { onClick: () => void }) => (
  <Button size="icon-sm" variant="ghost" aria-label="Show on the drawing" title="Show on the drawing" onClick={onClick}>
    <MapPin />
  </Button>
);

function Limit({ label, unit, value, fallback, hint, disabled, onChange }: { label: string; unit: string; value: number | undefined; fallback: number; hint: string; disabled: boolean; onChange: (v: string) => void }) {
  const [v, setV] = useState(value === undefined ? "" : String(value));
  return (
    <label className="grid grid-cols-[160px_1fr] items-center gap-x-3 gap-y-0.5 text-xs">
      <span>{label}</span>
      <span className="flex items-center gap-1.5">
        <Input value={v} placeholder={String(fallback)} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={() => v !== (value === undefined ? "" : String(value)) && onChange(v)} className="w-16 text-right" inputMode="decimal" /> {unit}
      </span>
      <span />
      <span className="text-2xs text-subtle">{hint}</span>
    </label>
  );
}
