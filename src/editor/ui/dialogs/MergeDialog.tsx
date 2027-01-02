"use client";
/** Bring changes from another version line (main line → customer variant, or back) into the working copy. */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Loader2 } from "lucide-react";
import { useEditor } from "../../store";
import { useEditorUI } from "../context";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge, Checkbox, Spinner } from "@/components/ui/misc";
import { api } from "@/lib/fetcher";
import { cn, fmtDate } from "@/lib/utils";
import { applyMerge, defaultPick, planMerge, withNeeds, type MergeChange, type MergeResult, type MergeState } from "@/core/merge";
import type { MergeInput, MergeSource } from "@/lib/merges";

type Sources = { sources: MergeSource[]; history: { from: string; applied: number; skipped: number; by: string; at: string }[] };

const GROUPS: { state: MergeState; title: string; hint: string }[] = [
  { state: "conflict", title: "To decide", hint: "Tick a change to take theirs. Unticked, this version stays as it is." },
  { state: "clean", title: "Can be taken as they are", hint: "Only the other version changed these." },
  { state: "data", title: "Data of components redrawn here", hint: "The component was drawn again in this version under the same reference. Only its data is taken." },
  { state: "skipped", title: "Left out before", hint: "Unchanged since you left them out." },
  { state: "missing", title: "Not in this version", hint: "These belong to components or sheets this version does not have. Nothing to take." },
];
const SIGN = { added: "+", removed: "−", changed: "~" } as const;
const TONE = { added: "text-success", removed: "text-danger", changed: "text-warning" } as const;
const LIMIT = 150;
const status = (s: string) => s.toLowerCase().replace(/_/g, " ");

export function MergeDialog({ onClose }: { onClose: () => void }) {
  const v = useEditor((s) => s.version);
  const doc = useEditor((s) => s.doc);
  const ui = useEditorUI();
  const [src, setSrc] = useState<Sources | null>(null);
  const [error, setError] = useState("");
  const [from, setFrom] = useState("");
  const [input, setInput] = useState<MergeInput | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [looks, setLooks] = useState(false);
  const [open, setOpen] = useState<Set<MergeState>>(new Set(["conflict", "clean", "data"]));
  const [all, setAll] = useState<Set<MergeState>>(new Set());

  useEffect(() => {
    if (!v) return;
    api<Sources>(`/api/versions/${v.versionId}/merge`)
      .then((r) => {
        setSrc(r);
        setFrom((r.sources.find((s) => s.suggested) ?? r.sources[0])?.id ?? "");
      })
      .catch((e: Error) => setError(e.message));
  }, [v]);

  // compared with the drawing as it is now, so edits made meanwhile (also by others) are seen
  const plan = useMemo(() => (input ? planMerge(input.bases, input.theirs, doc, { skipped: input.skipped }) : null), [input, doc]);
  const chosen = useMemo(() => picked ?? new Set(plan ? defaultPick(plan) : []), [picked, plan]);
  const taken = useMemo(() => (plan ? withNeeds(plan, chosen) : new Set<string>()), [plan, chosen]);

  if (!v) return null;
  const compare = async () => {
    setLoading(true);
    setError("");
    try {
      await ui.saveNow();
      setInput(await api<MergeInput>(`/api/versions/${v.versionId}/merge?from=${encodeURIComponent(from)}`));
      setPicked(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const toggle = (keys: string[], on: boolean) => {
    const n = new Set(chosen);
    for (const k of keys) {
      if (on) n.add(k);
      else n.delete(k);
    }
    setPicked(n);
  };
  const apply = async () => {
    if (!plan || !input) return;
    let result: MergeResult | null = null;
    const ok = useEditor.getState().apply(`Bring changes from v${input.from.label}`, (d) => {
      result = applyMerge(d, input.theirs, plan, chosen);
    });
    if (!ok || !result) return ui.toast("This version cannot be changed", { tone: "error" });
    const r = result as MergeResult;
    // what a person looked at and left out is not offered again unless it changes
    const skipped = plan.changes.filter((c) => !taken.has(c.key) && !c.layout && (c.state === "clean" || c.state === "data" || c.state === "conflict")).map((c) => c.mark);
    onClose();
    ui.toast([`${r.applied} change${r.applied === 1 ? "" : "s"} from v${input.from.label} taken. Look at the sheets, then commit.`, ...r.notes].join(" "));
    try {
      await ui.saveNow();
      await api(`/api/versions/${v.versionId}/merge`, { method: "POST", json: { fromVersionId: input.from.id, fromHash: input.from.hash, applied: r.applied, skipped } });
    } catch (e) {
      ui.toast(`The changes are in the drawing, but Volt could not record the merge: ${(e as Error).message}`, { tone: "error" });
    }
  };

  const list = plan?.changes.filter((c) => looks || !c.layout) ?? [];
  const layoutOnly = plan?.changes.filter((c) => c.layout && c.state !== "missing").length ?? 0;
  const undecided = list.filter((c) => c.state === "conflict" && !taken.has(c.key)).length;
  const chosenSource = src?.sources.find((s) => s.id === from);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={input ? `Changes of v${input.from.label} for v${v.label}` : "Bring changes from another version"}
        description={input ? `What v${input.from.label} changed since v${input.base.label}, the version both come from.` : `Take changes made in the main line or a variant into v${v.label}. You choose which.`}
        wide={input ? "xl" : undefined}
      >
        {error && <p className="mb-2 rounded-md border border-danger/25 bg-danger-soft px-2.5 py-1.5 text-xs text-danger">{error}</p>}
        {!input ? (
          !src ? (
            !error && <Spinner />
          ) : !src.sources.length ? (
            <p className="text-xs text-muted">No other version line builds on the same version as v{v.label}. Create a customer variant from a version, and changes can go both ways.</p>
          ) : (
            <div className="space-y-3">
              <ul className="max-h-72 divide-y divide-border overflow-auto rounded-md border border-border" role="radiogroup" aria-label="Version to take changes from">
                {src.sources.map((s) => (
                  <li key={s.id}>
                    <label className={cn("flex cursor-pointer items-start gap-2 px-2.5 py-2 text-xs hover:bg-panel-2", from === s.id && "bg-hover")}>
                      <input type="radio" name="merge-from" checked={from === s.id} onChange={() => setFrom(s.id)} className="mt-0.5 accent-[var(--accent)]" />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <b className="font-medium">v{s.label}</b> <span className="text-muted">{s.line}</span> <Badge>{status(s.status)}</Badge>
                          {s.merged && <Badge>taken before</Badge>}
                        </span>
                        {s.summary && <span className="block truncate text-2xs text-muted">{s.summary}</span>}
                      </span>
                      <span className="text-2xs text-subtle">{fmtDate(s.createdAt)}</span>
                    </label>
                  </li>
                ))}
              </ul>
              {chosenSource?.status === "DRAFT" && <p className="text-2xs text-warning">v{chosenSource.label} is still a draft: it may change after you take from it. You can bring the later changes again.</p>}
              {src.history.length > 0 && (
                <div className="text-2xs text-muted">
                  <p className="font-medium">Earlier</p>
                  {src.history.slice(0, 5).map((h, i) => (
                    <p key={i}>
                      v{h.from}: {h.applied} taken{h.skipped ? `, ${h.skipped} left out` : ""} ({h.by}, {fmtDate(h.at)})
                    </p>
                  ))}
                </div>
              )}
            </div>
          )
        ) : !list.length ? (
          <p className="text-xs text-muted">
            Nothing to take: v{v.label} already has what v{input.from.label} changed{layoutOnly ? `, apart from ${layoutOnly} changes of position or looks` : ""}.
          </p>
        ) : (
          <div className="max-h-[62vh] space-y-3 overflow-auto pr-1">
            {GROUPS.map((g) => {
              const items = list.filter((c) => c.state === g.state);
              if (!items.length) return null;
              const on = items.filter((c) => taken.has(c.key)).length;
              const isOpen = open.has(g.state);
              const shown = all.has(g.state) ? items : items.slice(0, LIMIT);
              return (
                <section key={g.state} className="rounded-md border border-border">
                  <header className="flex items-start gap-2 bg-panel-2 px-2.5 py-1.5">
                    {g.state !== "missing" && <Checkbox className="mt-0.5" checked={on === items.length ? true : on ? "indeterminate" : false} onCheckedChange={(x) => toggle(items.map((c) => c.key), !!x)} aria-label={`Tick all: ${g.title}`} />}
                    <button
                      className="min-w-0 flex-1 text-left"
                      aria-expanded={isOpen}
                      onClick={() => {
                        const n = new Set(open);
                        if (isOpen) n.delete(g.state);
                        else n.add(g.state);
                        setOpen(n);
                      }}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-medium">
                        {g.state === "conflict" && <AlertTriangle className="size-3.5 text-warning" />} {g.title} ({items.length})
                      </span>
                      <span className="block text-2xs text-muted">{g.hint}</span>
                    </button>
                    {g.state !== "missing" && <span className="text-2xs text-subtle tabular">{on} taken</span>}
                  </header>
                  {isOpen && (
                    <ul className="divide-y divide-border/60">
                      {shown.map((c, i) => (
                        <Item key={c.key} c={c} head={c.page !== shown[i - 1]?.page ? c.page : ""} on={taken.has(c.key)} brought={taken.has(c.key) && !chosen.has(c.key)} onToggle={(x) => toggle([c.key], x)} />
                      ))}
                      {items.length > shown.length && (
                        <li className="p-1.5 text-center">
                          <Button size="xs" variant="ghost" onClick={() => setAll(new Set([...all, g.state]))}>
                            Show {items.length - shown.length} more
                          </Button>
                        </li>
                      )}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
        {input && layoutOnly > 0 && (
          <label className="mt-2 flex items-center gap-1.5 text-xs text-muted">
            <Checkbox checked={looks} onCheckedChange={(x) => setLooks(!!x)} /> Also list {layoutOnly} change{layoutOnly === 1 ? "" : "s"} of position, routing or looks
          </label>
        )}
        <DialogFooter className="justify-between">
          <span className="text-2xs text-subtle">{input && list.length > 0 ? `${undecided ? `${undecided} undecided: this version keeps its own. ` : ""}One undo step takes everything back.` : ""}</span>
          <div className="flex gap-2">
            {input ? (
              <>
                <Button variant="ghost" onClick={() => setInput(null)}>
                  <ArrowLeft /> Other version
                </Button>
                <Button variant="primary" disabled={!taken.size} onClick={apply}>
                  Take {taken.size || ""} change{taken.size === 1 ? "" : "s"}
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button variant="primary" disabled={!from || loading} onClick={compare}>
                  {loading ? <Loader2 className="animate-spin" /> : <ArrowRight />} Compare
                </Button>
              </>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Item({ c, head, on, brought, onToggle }: { c: MergeChange; head: string; on: boolean; /** ticked because another change needs it */ brought: boolean; onToggle: (on: boolean) => void }) {
  return (
    <li>
      {head && <p className="bg-panel px-2.5 pt-1.5 text-2xs font-medium text-subtle">{head}</p>}
      <label className={cn("flex items-start gap-2 px-2.5 py-1.5 text-xs", c.state !== "missing" && "cursor-pointer hover:bg-panel-2")}>
        {c.state === "missing" ? <span className="w-4" /> : <Checkbox className="mt-0.5" checked={on} disabled={brought} onCheckedChange={(x) => onToggle(!!x)} aria-label={`${c.kind} ${c.label}`} />}
        <span className={cn("w-3 text-center font-mono", TONE[c.kind])}>{SIGN[c.kind]}</span>
        <span className="min-w-0 flex-1">
          <span>{c.label}</span>
          {c.details.length > 0 && <span className="block break-words text-2xs text-muted">{c.details.slice(0, 8).join(" · ")}</span>}
          {c.note && <span className={cn("block text-2xs", c.state === "conflict" ? "text-warning" : "text-subtle")}>{c.note}</span>}
          {brought && <span className="block text-2xs text-subtle">Comes along: another change needs it</span>}
        </span>
      </label>
    </li>
  );
}
