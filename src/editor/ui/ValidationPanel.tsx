"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, ChevronDown, ChevronRight, Info, RefreshCw, ShieldCheck } from "lucide-react";
import { useEditor } from "../store";
import { loadAccepted, showOnDrawing, useAccepted, useParts } from "../data";
import { useEditorUI } from "./context";
import { AcceptBox } from "./AcceptBox";
import { AcceptedList, ChecklistView, useChecklist } from "./Checklist";
import { countLevels, mayBeAccepted, RULE_TITLES, runChecks, splitAccepted, type Finding, type FindingLevel } from "@/core/findings";
import { measureText } from "@/core/render/canvas";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { Empty } from "@/components/ui/misc";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";

const ICON: Record<FindingLevel, React.ReactNode> = {
  error: <AlertCircle className="size-3.5 text-danger" />,
  warning: <AlertTriangle className="size-3.5 text-warning" />,
  info: <Info className="size-3.5 text-accent" />,
};
const CATEGORY: Record<Finding["category"], string> = { short: "Short circuits", safety: "Safety", wiring: "Wiring", connection: "Connections", section: "Wire sizes", load: "Loads", naming: "Naming", drawing: "Drawing" };
const LIMIT = 300;
/** from this many findings of one rule on, they fold into one line */
const FOLD = 5;

export function ValidationPanel() {
  const doc = useEditor((s) => s.doc);
  const version = useEditor((s) => s.version);
  const ui = useEditorUI();
  const { index } = useParts();
  const { accepted, canAccept, reload } = useAccepted();
  const [found, setFound] = useState<Finding[] | null>(null);
  const [lib, setLib] = useState<Record<string, { revision: number; status: string } | null>>({});
  const [level, setLevel] = useState<FindingLevel | "all">("all");
  const [category, setCategory] = useState<Finding["category"] | "all">("all");
  /** key of the finding, or code of the rule, whose reason is being typed */
  const [accepting, setAccepting] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const [showAccepted, setShowAccepted] = useState(false);
  const [showList, setShowList] = useState(false);
  const [tick, setTick] = useState(0);
  const checklist = useChecklist(`${accepted.length}/${tick}`);

  useEffect(() => {
    const ids = [...new Set(Object.values(doc.defs).map((d) => d.source?.libraryElementId).filter(Boolean))] as string[];
    if (!ids.length) return;
    fetch(`/api/library/status?ids=${ids.join(",")}`)
      .then((r) => (r.ok ? r.json() : { items: {} }) as Promise<{ items?: Record<string, { revision: number; status: string } | null> }>)
      .then((j) => setLib(j.items ?? {}))
      .catch(() => {});
  }, [doc.defs, tick]);

  useEffect(() => {
    const t = setTimeout(() => setFound(runChecks(doc, { validate: { library: lib, measure: measureText }, parts: index })), 400);
    return () => clearTimeout(t);
  }, [doc, lib, index, tick]);

  const { open, accepted: done } = useMemo(() => splitAccepted(found ?? [], accepted), [found, accepted]);
  const counts = useMemo(() => countLevels(open), [open]);
  const cats = useMemo(() => (Object.keys(CATEGORY) as Finding["category"][]).map((c) => [c, open.filter((f) => f.category === c && (level === "all" || f.level === level)).length] as const).filter(([, n]) => n), [open, level]);
  const shown = open.filter((f) => (level === "all" || f.level === level) && (category === "all" || f.category === category));
  const rules = useMemo(() => {
    const m = new Map<string, Finding[]>();
    for (const f of shown) m.set(`${f.level}/${f.code}`, [...(m.get(`${f.level}/${f.code}`) ?? []), f]);
    return [...m];
  }, [shown]);
  const missing = checklist?.items.filter((i) => !i.ok) ?? [];
  // only what the current drawing still shows
  const used = accepted.filter((a) => done.some((f) => f.key === a.key));

  const accept = async (list: Finding[], reason: string) => {
    if (!version) return;
    try {
      // what is recorded is what Volt finds in the saved drawing
      if (version.editable) await ui.saveNow();
      const keys = [...new Set(list.map((f) => f.key))];
      let closed = 0;
      for (let i = 0; i < keys.length; i += 500) closed += (await api<{ closed: number }>(`/api/versions/${version.versionId}/findings`, { method: "POST", json: { keys: keys.slice(i, i + 500), reason } })).closed;
      await loadAccepted(version.versionId);
      setAccepting(null);
      ui.toast(`Accepted: no longer reported in this project${closed ? `. ${closed} comment${closed === 1 ? "" : "s"} of the AI reviewer closed` : ""}`);
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    }
  };
  const withdraw = async (id: string) => {
    try {
      await api(`/api/findings/${id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    }
  };

  return (
    <div className="flex h-full flex-col">
      {checklist && checklist.items.length > 0 && (
        <div className="border-b border-border">
          <button className="flex h-8 w-full items-center gap-2 px-3 text-left hover:bg-panel-2" onClick={() => setShowList(!showList)} aria-expanded={showList}>
            <span className="text-xs font-medium">Release checklist</span>
            <span className={cn("ml-auto text-2xs", missing.some((i) => i.mode === "block") ? "text-danger" : missing.length ? "text-warning" : "text-success")}>{missing.length ? `${missing.length} open` : "Complete"}</span>
            {showList ? <ChevronDown className="size-3 text-subtle" /> : <ChevronRight className="size-3 text-subtle" />}
          </button>
          {showList && (
            <div className="px-3 pb-3">
              <ChecklistView list={checklist} frozen={!version?.editable} />
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        {(["all", "error", "warning", "info"] as const).map((k) => (
          <button key={k} onClick={() => setLevel(k)} aria-pressed={level === k} className={cn("flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-2xs", level === k ? "bg-hover font-medium" : "text-subtle hover:bg-hover")} aria-label={k === "all" ? "All findings" : `${counts[k]} ${k === "info" ? "notes" : `${k}s`}`}>
            {k !== "all" && ICON[k]}
            {k === "all" ? "All" : counts[k]}
          </button>
        ))}
        <NativeSelect value={cats.some(([c]) => c === category) ? category : "all"} onChange={(e) => setCategory(e.target.value as typeof category)} className="ml-1 h-6 min-w-0 flex-1 text-2xs" aria-label="Kind of finding">
          <option value="all">Every kind</option>
          {cats.map(([c, n]) => (
            <option key={c} value={c}>
              {CATEGORY[c]} ({n})
            </option>
          ))}
        </NativeSelect>
        <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="Run the checks again" title="Run the checks again" onClick={() => setTick((t) => t + 1)}>
          <RefreshCw />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!found ? null : !shown.length ? (
          <Empty icon={<ShieldCheck />} title={open.length ? "Nothing of this kind" : "No issues found"}>
            {open.length ? "Choose another level or kind above." : "Connections, short circuits, wire sizes, loads, naming and drawing consistency are checked as you work."}
          </Empty>
        ) : (
          <ul>
            {rules.map(([rule, list]) => {
              const fold = list.length >= FOLD;
              const on = !fold || unfolded.has(rule);
              const f0 = list[0];
              return (
                <Fragment key={rule}>
                  {fold && (
                    <li className="group border-b border-border">
                      <div className="relative flex items-start gap-2 px-3 py-2 hover:bg-panel-2">
                        <span className="mt-0.5">{ICON[f0.level]}</span>
                        <button
                          className="min-w-0 flex-1 text-left"
                          aria-expanded={on}
                          onClick={() => {
                            const n = new Set(unfolded);
                            if (on) n.delete(rule);
                            else n.add(rule);
                            setUnfolded(n);
                          }}
                        >
                          <span className="flex items-start gap-1 text-xs font-medium leading-snug">
                            <span className="flex-1">{RULE_TITLES[f0.code] ?? CATEGORY[f0.category]}</span>
                            <span className="text-subtle tabular">{list.length}</span>
                            {on ? <ChevronDown className="mt-0.5 size-3 text-subtle" /> : <ChevronRight className="mt-0.5 size-3 text-subtle" />}
                          </span>
                          {!on && <span className="mt-0.5 block text-2xs leading-snug text-muted">e.g. {f0.message}</span>}
                        </button>
                        {canAccept && mayBeAccepted(f0) && accepting !== rule && <AcceptButton label={`Accept all ${list.length}…`} onClick={() => setAccepting(rule)} />}
                      </div>
                      {accepting === rule && (
                        <div className="px-3 pb-3 pl-8">
                          <AcceptBox count={list.length} onAccept={(r) => accept(list, r)} onCancel={() => setAccepting(null)} />
                        </div>
                      )}
                    </li>
                  )}
                  {on &&
                    list.slice(0, LIMIT).map((f, k) => (
                      <li key={`${f.key}/${k}`} className={cn("group border-b border-border", fold && "bg-panel-2/50")}>
                        <div className={cn("relative flex items-start gap-2 px-3 py-2 hover:bg-panel-2", fold && "pl-8")}>
                          {!fold && <span className="mt-0.5">{ICON[f.level]}</span>}
                          <button className="min-w-0 flex-1 text-left" onClick={() => showOnDrawing(ui, f.ids, f.pageId)}>
                            <span className="block text-xs leading-snug">{f.message}</span>
                            {f.suggestion && <span className="mt-0.5 block text-2xs leading-snug text-muted">{f.suggestion}</span>}
                          </button>
                          {canAccept && mayBeAccepted(f) && accepting !== f.key && <AcceptButton label="Accept…" onClick={() => setAccepting(f.key)} />}
                        </div>
                        {accepting === f.key && (
                          <div className="px-3 pb-3 pl-8">
                            <AcceptBox onAccept={(r) => accept([f], r)} onCancel={() => setAccepting(null)} />
                          </div>
                        )}
                      </li>
                    ))}
                  {on && list.length > LIMIT && <li className="border-b border-border px-3 py-2 text-2xs text-subtle">{list.length - LIMIT} more of this kind.</li>}
                </Fragment>
              );
            })}
          </ul>
        )}
        {used.length > 0 && (
          <div className="border-t border-border">
            <button className="flex h-8 w-full items-center gap-2 px-3 text-left text-xs text-muted hover:bg-panel-2" onClick={() => setShowAccepted(!showAccepted)} aria-expanded={showAccepted}>
              {showAccepted ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {used.length} accepted as intended
            </button>
            {showAccepted && (
              <div className="px-3 pb-3">
                <AcceptedList list={used} onWithdraw={canAccept ? (a) => void withdraw(a.id) : undefined} />
              </div>
            )}
          </div>
        )}
      </div>
      <p className="border-t border-border p-3 text-2xs leading-snug text-subtle">These checks compare the drawing with itself and with common rules. Passing them does not prove electrical safety, standards compliance or design correctness.</p>
    </div>
  );
}

/** lies over the end of the row, so the text keeps its width */
const AcceptButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button size="xs" variant="secondary" className="absolute bottom-1.5 right-2 opacity-0 shadow-sm focus-visible:opacity-100 group-hover:opacity-100" onClick={onClick}>
    {label}
  </Button>
);
