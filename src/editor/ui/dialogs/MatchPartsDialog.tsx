"use client";
/** Match parts: the drawing's part numbers next to the parts list, written the agreed way in one step. */
import { useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, MapPin } from "lucide-react";
import { useEditor } from "../../store";
import { showOnDrawing, useParts } from "../../data";
import { useEditorUI } from "../context";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge, Checkbox, Spinner, Table } from "@/components/ui/misc";
import { applyPart, partLines, type PartLine } from "@/core/part-apply";
import { compactRefs } from "@/core/bom";

const keyOf = (l: PartLine) => `${l.text}|${l.manufacturer}`;

export function MatchPartsDialog({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const editable = useEditor((s) => !s.version || s.version.editable);
  const ui = useEditorUI();
  const { parts, index, canEdit, loaded } = useParts();
  const lines = useMemo(() => partLines(doc, index), [doc, index]);
  const fix = lines.filter((l) => l.part && !l.ok);
  const unknown = lines.filter((l) => !l.part);
  const fine = lines.filter((l) => l.ok);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  // exact matches are ticked; a similar one is a person's decision
  const chosen = picked ?? new Set(fix.filter((l) => l.how === "exact" && l.part!.status !== "OBSOLETE").map(keyOf));
  const todo = fix.filter((l) => chosen.has(keyOf(l)));
  const toggle = (l: PartLine, on: boolean) => {
    const n = new Set(chosen);
    if (on) n.add(keyOf(l));
    else n.delete(keyOf(l));
    setPicked(n);
  };
  const apply = () => {
    let n = 0;
    useEditor.getState().apply("Match parts with the parts list", (d) => {
      for (const l of todo) n += applyPart(d, l.ids, l.part!);
    });
    ui.toast(`${n} component${n === 1 ? "" : "s"} updated from the parts list`);
    setPicked(null);
  };
  const refs = (l: PartLine) => compactRefs(l.refs);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Match parts with the parts list" description="Gives components the agreed part number, manufacturer and supplier. A rating is filled in only where none is written." wide="xl">
        {!loaded ? (
          <Spinner />
        ) : !parts.length ? (
          <p className="text-xs text-muted">
            The parts list is empty. {canEdit ? "Fill it from the part numbers your drawings already use:" : "People who publish library components fill it:"}{" "}
            <Link href="/parts" className="text-accent hover:underline">
              open the parts list
            </Link>
            .
          </p>
        ) : (
          <div className="max-h-[60vh] space-y-3 overflow-auto">
            {fix.length > 0 ? (
              <div className="rounded-md border border-border">
                <Table className="[&_td]:py-1.5 [&_td]:align-top">
                  <thead>
                    <tr>
                      {editable && <th className="w-6" />}
                      <th>Components</th>
                      <th>In the drawing</th>
                      <th>In the parts list</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {fix.map((l) => (
                      <tr key={keyOf(l)}>
                        {editable && (
                          <td>
                            <Checkbox checked={chosen.has(keyOf(l))} onCheckedChange={(x) => toggle(l, !!x)} aria-label={`Use ${l.part!.partNumber} for ${refs(l)}`} />
                          </td>
                        )}
                        <td className="max-w-48">
                          <span className="font-medium">{refs(l)}</span>
                          <span className="block truncate text-2xs text-muted">{l.name}</span>
                        </td>
                        <td>
                          {l.text}
                          <span className="block text-2xs text-muted">{l.manufacturer || "no manufacturer"}</span>
                        </td>
                        <td>
                          <span className="flex flex-wrap items-center gap-1.5">
                            {l.part!.partNumber}
                            {l.how === "similar" && <Badge tone="warning">check</Badge>}
                            {l.part!.status === "OBSOLETE" && <Badge tone="danger">obsolete</Badge>}
                            {l.part!.status === "DRAFT" && <Badge>not approved</Badge>}
                          </span>
                          <span className="block text-2xs text-muted">{[l.part!.manufacturer, l.part!.name].filter(Boolean).join(" · ")}</span>
                        </td>
                        <td>
                          <Button size="icon-sm" variant="ghost" aria-label="Show on the drawing" title="Show on the drawing" onClick={() => (onClose(), showOnDrawing(ui, l.ids))}>
                            <MapPin />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <CheckCircle2 className="size-3.5 text-success" /> {fine.length ? `${fine.length} part${fine.length === 1 ? " is" : "s are"} written as in the parts list.` : "No component of this drawing is in the parts list yet."}
              </p>
            )}
            {unknown.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium">Not in the parts list ({unknown.length})</p>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {unknown.map((l) => (
                    <li key={keyOf(l)} className="flex items-baseline gap-2 px-2.5 py-1 text-xs">
                      <span className="w-40 shrink-0 truncate font-medium">{refs(l)}</span>
                      <span className="min-w-0 flex-1 truncate">{[l.manufacturer, l.text].filter(Boolean).join(" ")}</span>
                    </li>
                  ))}
                </ul>
                {canEdit && (
                  <p className="pt-1 text-2xs text-muted">
                    Add them under{" "}
                    <Link href="/parts" className="text-accent hover:underline">
                      Parts → To add
                    </Link>
                    .
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {editable && fix.length > 0 && (
            <Button variant="primary" disabled={!todo.length} onClick={apply}>
              Update {todo.reduce((n, l) => n + l.ids.length, 0)} component{todo.reduce((n, l) => n + l.ids.length, 0) === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
