"use client";
/** The release checklist: what this version still misses, and the findings the team accepted. */
import { useMemo, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ChevronDown, ChevronRight, ShieldCheck, Undo2 } from "lucide-react";
import { useEffect } from "react";
import { useEditor } from "../store";
import { showOnDrawing, useAccepted, useLater } from "../data";
import { useEditorUI } from "./context";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { cn, fmtDate } from "@/lib/utils";
import type { Checklist, ChecklistItem } from "@/core/checklist";
import type { AcceptedFinding } from "@/core/findings";

/** the checklist of the saved drawing; read again when the drawing was saved or `tick` changes */
export function useChecklist(tick: unknown = 0): Checklist | null {
  const versionId = useEditor((s) => s.version?.versionId);
  const saved = useLater(useEditor((s) => s.lastSavedAt), 1500);
  const [c, setC] = useState<Checklist | null>(null);
  useEffect(() => {
    if (!versionId) return;
    let live = true;
    api<Checklist>(`/api/versions/${versionId}/checklist`)
      .then((r) => live && setC(r))
      .catch(() => live && setC(null));
    return () => {
      live = false;
    };
  }, [versionId, saved, tick]);
  return c;
}

export function ChecklistView({ list, frozen, onShow }: { list: Checklist; /** the version is submitted: nothing here stops it any more */ frozen?: boolean; onShow?: () => void }) {
  const ui = useEditorUI();
  const [open, setOpen] = useState<string | null>(null);
  if (!list.items.length) return <p className="text-2xs text-subtle">Every point of the release checklist is turned off (Administration → General → Release checklist).</p>;
  const icon = (i: ChecklistItem) => (i.ok ? <CheckCircle2 className="size-3.5 text-success" /> : i.mode === "block" ? <Ban className="size-3.5 text-danger" /> : <AlertTriangle className="size-3.5 text-warning" />);
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {list.items.map((i) => (
        <li key={i.id}>
          <button className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left hover:bg-panel-2 disabled:cursor-default disabled:hover:bg-transparent" disabled={i.ok} aria-expanded={i.ok ? undefined : open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}>
            <span className="mt-px shrink-0">{icon(i)}</span>
            <span className="min-w-0 flex-1 text-xs leading-snug">
              {i.ok ? i.label : i.text}
              {!i.ok && i.mode === "block" && !frozen && <span className="block text-2xs text-danger">Must be complete before the version can be submitted</span>}
            </span>
            {!i.ok && (open === i.id ? <ChevronDown className="mt-0.5 size-3 text-subtle" /> : <ChevronRight className="mt-0.5 size-3 text-subtle" />)}
          </button>
          {open === i.id && !i.ok && (
            <div className="space-y-1.5 bg-panel-2 px-2.5 py-2 pl-8 text-2xs text-muted">
              <ul className="list-disc space-y-0.5 pl-3">
                {i.examples.map((e, k) => (
                  <li key={k}>{e}</li>
                ))}
                {i.count > i.examples.length && <li>and {i.count - i.examples.length} more</li>}
              </ul>
              {i.ids.length > 0 && (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    showOnDrawing(ui, i.ids);
                    onShow?.();
                  }}
                >
                  Show on the drawing
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** accepted findings with their reasons; `onWithdraw` when the viewer may take them back */
export function AcceptedList({ list, onWithdraw }: { list: AcceptedFinding[]; onWithdraw?: (a: AcceptedFinding) => void }) {
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {list.map((a) => (
        <li key={a.id} className="flex items-start gap-2 px-2.5 py-2">
          <ShieldCheck className="mt-px size-3.5 shrink-0 text-subtle" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-xs leading-snug">{a.message}</p>
            <p className="text-2xs text-muted">“{a.reason}”</p>
            <p className="text-2xs text-subtle">
              {a.by}, {fmtDate(a.at)}
              {a.version ? `, v${a.version}` : ""}
            </p>
          </div>
          {onWithdraw && (
            <Button size="icon-sm" variant="ghost" aria-label="Report this finding again" title="Report this finding again" onClick={() => onWithdraw(a)}>
              <Undo2 />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** for the Review panel: what approvers should know before they sign */
export function ChecklistCard() {
  const status = useEditor((s) => s.version?.status);
  const { accepted } = useAccepted();
  const list = useChecklist(accepted.length);
  const [open, setOpen] = useState(false);
  const open_ = useMemo(() => list?.items.filter((i) => !i.ok) ?? [], [list]);
  if (!list) return null;
  const frozen = status !== "DRAFT" && status !== "CHANGES_REQUESTED";
  return (
    <section className="border-b border-border">
      <button className="flex h-8 w-full items-center gap-2 px-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="text-2xs font-semibold uppercase tracking-wide text-subtle">Release checklist</span>
        <span className={cn("ml-auto text-2xs", open_.some((i) => i.mode === "block") && !frozen ? "text-danger" : open_.length ? "text-warning" : "text-success")}>{open_.length ? `${open_.length} open` : "Complete"}</span>
        {open ? <ChevronDown className="size-3 text-subtle" /> : <ChevronRight className="size-3 text-subtle" />}
      </button>
      {open && (
        <div className="space-y-3 px-3 pb-3">
          <ChecklistView list={list} frozen={frozen} />
          {list.accepted.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-2xs text-muted">
                {list.accepted.length} finding{list.accepted.length === 1 ? "" : "s"} accepted as intended
              </p>
              <AcceptedList list={list.accepted} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
