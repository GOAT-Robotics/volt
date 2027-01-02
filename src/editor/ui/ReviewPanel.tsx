"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CornerDownRight, MapPin, RotateCcw, X, MessageSquare, ThumbsDown, AlertCircle, Clock, Bot, Sparkles, ChevronDown, ChevronRight, Eye, EyeOff, PenLine, Eraser, ShieldCheck } from "lucide-react";
import { ClearAiFindings } from "./WorkflowCard";
import { setAiHidden, setCommentsHidden, useEditor, type CommentPin } from "../store";
import { useEditorUI } from "./context";
import { AcceptBox } from "./AcceptBox";
import { loadAccepted, useAccepted } from "../data";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Avatar, Badge, Empty, Spinner } from "@/components/ui/misc";
import { StatusBadge } from "@/components/ui/status";
import { api } from "@/lib/fetcher";
import { cn, relTime, fmtDate } from "@/lib/utils";
import { emptySel } from "@/core/ops";
import { ChangeList, locateChange } from "./HistoryPanel";
import type { Change } from "@/core/diff";
import { refreshFlow } from "./flow";

/** versions whose threads can still be resolved or reopened (lib/comment-actions › OPEN_FOR_COMMENTS) */
const THREADS_OPEN = ["DRAFT", "CHANGES_REQUESTED", "IN_REVIEW", "IMPORTED"];

type C = {
  id: string;
  pageId: string | null;
  anchor: { type: string; id?: string; x: number; y: number } | null;
  parentId: string | null;
  body: string;
  status: string;
  author: { id: string; name: string; bot?: boolean };
  /** about a check finding: it can be accepted as intended */
  acceptable?: boolean;
  /** came from a .volt file: written on another server, imported by `by` */
  imported?: { from: string; email: string | null; by: string } | null;
  createdAt: string;
};

type AiStatus = {
  enabled: boolean;
  model: string | null;
  canRun: boolean;
  running: boolean;
  startedAt: string | null;
  last: { at: string; status: "DONE" | "FAILED"; summary: string; findings: number; errors: number; warnings: number; suggestions: number; model: string | null; error: string | null; truncated: boolean } | null;
};

export type ReviewInfo = {
  review: {
    id: string;
    status: string;
    /** a review record imported from a .volt file: where it took place */
    importedFrom?: string | null;
    dueDate: string | null;
    instructions: string;
    sequential: boolean;
    submittedBy: string;
    assignments: { id: string; order: number; userName: string | null; groupName: string | null; stepName?: string | null; decision: string; reason: string | null; decidedAt: string | null; decidedByName: string | null }[];
  } | null;
  canDecide: boolean;
  canApprove: boolean;
  canRecall?: boolean;
  versionStatus?: string;
  /** why this viewer cannot decide or approve */
  blockers: string[];
  /** what the review still needs before it completes */
  waiting?: string[];
  /** approving signs: the statement the approver confirms and the name they type */
  signing?: { statement: string; name: string };
};

/** The Comments panel: threads on the drawing (the review itself is in the Review panel, ReviewProcess.tsx). */
export function ReviewPanel() {
  const v = useEditor((s) => s.version);
  const active = useEditor((s) => s.activeComment);
  const commentsHidden = useEditor((s) => s.commentsHidden);
  const aiHidden = useEditor((s) => s.aiHidden);
  const [list, setList] = useState<C[] | null>(null);
  const [filter, setFilter] = useState<"open" | "ai" | "all">("open");
  const [draft, setDraft] = useState<{ pageId: string; anchor: C["anchor"] } | null>(null);
  const [bulk, setBulk] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const focus = useEditor((s) => s.reviewFocus);
  const ui = useEditorUI();

  const load = useCallback(async () => {
    if (!v) return;
    try {
      const j = await api<{ comments: C[] }>(`/api/versions/${v.versionId}/comments`);
      setList(j.comments);
    } catch (e) {
      setList([]);
      ui.toast((e as Error).message, { tone: "error" });
    }
    void refreshFlow();
  }, [v, ui]);

  // pins on the drawing (AI findings left out while they are hidden)
  useEffect(() => {
    if (!list) return;
    const roots = list.filter((c) => !c.parentId && !(aiHidden && c.author.bot));
    useEditor.getState().set(
      "comments",
      roots.map<CommentPin>((c) => ({ id: c.id, pageId: c.pageId, anchor: c.anchor, status: c.status, body: c.body, author: c.author.name, createdAt: c.createdAt, replies: list.filter((x) => x.parentId === c.id).length })),
    );
  }, [list, aiHidden]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const pending = useEditor((s) => s.pendingComment);
  useEffect(() => {
    if (!pending) return;
    setDraft({ pageId: pending.pageId, anchor: pending.anchor });
    useEditor.getState().set("pendingComment", null);
  }, [pending]);

  const roots = useMemo(
    () =>
      (list ?? []).filter(
        (c) => !c.parentId && !(aiHidden && c.author.bot && filter !== "ai") && (filter === "all" || ((c.status === "OPEN" || c.status === "REOPENED") && (filter === "open" || c.author.bot))),
      ),
    [list, filter, aiHidden],
  );
  const hiddenAi = aiHidden ? (list ?? []).filter((c) => !c.parentId && c.author.bot && (c.status === "OPEN" || c.status === "REOPENED")).length : 0;

  // "Go through open comments" from the Review panel or the header
  useEffect(() => {
    if (!focus || focus.target !== "comments") return;
    if (filter !== "open") return setFilter("open");
    if (!listRef.current) return; // not rendered yet: tried again when the comments have loaded
    listRef.current.scrollIntoView({ block: "start", behavior: "smooth" });
    useEditor.getState().set("reviewFocus", null);
  }, [focus, filter, list]);

  const closable = roots.filter((c) => c.status === "OPEN" || c.status === "REOPENED");

  const locate = (c: C) => {
    const s = useEditor.getState();
    s.set("activeComment", c.id);
    if (c.pageId && c.pageId !== s.pageId) s.setPage(c.pageId);
    if (c.anchor) {
      requestAnimationFrame(() => {
        ui.engine.current?.centerOn(c.anchor!, Math.max(ui.engine.current.view.s, 1.5));
        if (c.anchor?.type === "element" && c.anchor.id) s.setSel({ ...emptySel(), elements: [c.anchor.id] });
        if (c.anchor?.type === "wire" && c.anchor.id) s.setSel({ ...emptySel(), wires: [c.anchor.id] });
      });
    }
  };

  if (!v) return null;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex rounded-md border border-border p-0.5 text-2xs">
          {(["open", "ai", "all"] as const).map((k) => (
            <button key={k} onClick={() => setFilter(k)} className={cn("whitespace-nowrap rounded px-2 py-0.5", filter === k ? "bg-hover font-medium" : "text-subtle")}>
              {k === "open" ? "Open" : k === "ai" ? "AI open" : "All"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {v.canComment && THREADS_OPEN.includes(v.status) && filter !== "all" && closable.length >= 2 && (
            <Button size="xs" variant="ghost" aria-expanded={bulk} onClick={() => setBulk((x) => !x)} title="Resolve or mark won’t fix all the threads listed below, with one note">
              <Check /> Close all…
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-pressed={aiHidden}
            aria-label={aiHidden ? "Show AI reviewer findings" : "Hide AI reviewer findings"}
            title={aiHidden ? "Show AI reviewer findings" : "Hide AI reviewer findings (list and drawing)"}
            onClick={() => setAiHidden(!aiHidden)}
          >
            <Bot className={aiHidden ? "text-subtle" : undefined} />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-pressed={commentsHidden}
            aria-label={commentsHidden ? "Show comments on the drawing" : "Hide comments on the drawing"}
            title={commentsHidden ? "Show comments on the drawing (⇧C)" : "Hide comments on the drawing (⇧C)"}
            onClick={() => setCommentsHidden(!commentsHidden)}
          >
            {commentsHidden ? <EyeOff className="text-subtle" /> : <Eye />}
          </Button>
          {v.canComment && (
            <Button size="xs" variant="secondary" onClick={() => setDraft({ pageId: useEditor.getState().pageId, anchor: null })}>
              <MessageSquare /> Comment
            </Button>
          )}
        </div>
      </div>
      {commentsHidden && <p className="border-b border-border bg-panel-2 px-3 py-1.5 text-2xs text-muted">Comments are hidden on the drawing. They stay listed here.</p>}
      {aiHidden && filter !== "ai" && (
        <p className="flex items-center gap-1 border-b border-border bg-panel-2 px-3 py-1.5 text-2xs text-muted">
          <Bot className="size-3 shrink-0" />
          <span className="min-w-0 flex-1">AI reviewer findings are hidden{hiddenAi ? ` (${hiddenAi} open)` : ""}.</span>
          <button className="font-medium text-accent hover:underline" onClick={() => setAiHidden(false)}>
            Show
          </button>
        </p>
      )}
      {bulk && closable.length > 0 && (
        <BulkClose
          versionId={v.versionId}
          ids={closable.map((c) => c.id)}
          what={filter === "ai" ? "open AI findings" : "open threads"}
          onCancel={() => setBulk(false)}
          onDone={() => {
            setBulk(false);
            void load();
          }}
        />
      )}
      {draft && (
        <Composer
          placeholder={draft.anchor ? "Comment on this spot… use @name to mention" : "Comment on this page… use @name to mention"}
          onCancel={() => setDraft(null)}
          onSubmit={async (body, mentions) => {
            await api(`/api/versions/${v.versionId}/comments`, { method: "POST", json: { body, pageId: draft.pageId, anchor: draft.anchor, mentions } });
            setDraft(null);
            await load();
          }}
        />
      )}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {!list ? (
          <div className="flex justify-center p-6 text-subtle">
            <Spinner />
          </div>
        ) : !roots.length ? (
          <Empty icon={<MessageSquare />} title={filter === "open" ? "No open comments" : "No comments yet"}>
            {v.canComment ? "Press C and click the drawing to comment on a component, wire or area." : "Comments from reviewers appear here."}
          </Empty>
        ) : (
          roots.map((c) => <Thread key={c.id} root={c} replies={(list ?? []).filter((x) => x.parentId === c.id)} active={active === c.id} onLocate={() => locate(c)} reload={load} canComment={v.canComment} versionId={v.versionId} />)
        )}
      </div>
    </div>
  );
}

export function ReviewBox({ info, reload }: { info: ReviewInfo; reload: () => void }) {
  const r = info.review!;
  const [reason, setReason] = useState("");
  const [fullName, setFullName] = useState("");
  const [busy, setBusy] = useState(false);
  const ui = useEditorUI();
  const norm = (x: string) => x.trim().replace(/\s+/g, " ").toLowerCase();
  const nameOk = !!info.signing && norm(fullName) === norm(info.signing.name);
  const decide = async (decision: "APPROVED" | "REJECTED" | "CHANGES_REQUESTED") => {
    if (decision !== "APPROVED" && !reason.trim()) return ui.toast("Please give a reason", { tone: "error" });
    setBusy(true);
    try {
      const j = await api<{ versionStatus: string }>(`/api/reviews/${r.id}/decision`, { method: "POST", json: { decision, reason, ...(decision === "APPROVED" ? { fullName } : {}) } });
      setReason("");
      setFullName("");
      // the workflow card shows the new state; changes requested makes the version a draft again (reload)
      const f = await refreshFlow();
      if (decision !== "APPROVED") ui.toast(decision === "REJECTED" ? "Rejected — the author is notified" : "Changes requested — the version is back with the author");
      else if (j.versionStatus === "RELEASED") ui.toast("Approved and signed — the version is released. Its digitally signed PDF is ready in a moment.", { tone: "success" });
      else ui.toast(`Your approval is signed and recorded. Still waiting for ${f?.waiting.join("; ") || "the other approvers"}.`, { tone: "success" });
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <div id="volt-review-decide" className="scroll-mt-2 border-b border-border p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold">Review{r.importedFrom ? <span className="font-normal text-muted"> at {r.importedFrom}</span> : null}</span>
        <StatusBadge status={r.status} />
      </div>
      {r.instructions && <p className="mb-2 whitespace-pre-wrap text-2xs text-muted">{r.instructions}</p>}
      {r.dueDate && (
        <p className="mb-2 flex items-center gap-1 text-2xs text-muted">
          <Clock className="size-3" /> Due {fmtDate(r.dueDate, false)}
        </p>
      )}
      <ul className="mb-2 space-y-1">
        {r.assignments.map((a) => (
          <li key={a.id} className="flex items-center gap-2 text-2xs">
            {r.sequential && <span className="w-3 text-subtle tabular">{a.order + 1}</span>}
            <Avatar name={a.userName ?? a.groupName ?? "?"} size={16} />
            <span className="min-w-0 flex-1 truncate">
              {a.userName ?? `${a.groupName} (group)`}
              {a.stepName && <span className="ml-1 text-subtle" title="Mandatory approval step — one approval from its people is required">· {a.stepName}</span>}
            </span>
            <StatusBadge status={a.decision} />
          </li>
        ))}
      </ul>
      {info.canDecide && r.status === "OPEN" && (
        <div className="space-y-1.5">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Comment (required to reject or request changes)" rows={2} onKeyDown={(e) => e.stopPropagation()} />
          {info.blockers.length > 0 && (
            <p className="flex items-start gap-1 text-2xs text-warning">
              <AlertCircle className="mt-0.5 size-3 shrink-0" />
              {info.blockers.join(" · ")}
            </p>
          )}
          {info.canApprove && info.signing && (
            <form
              className="space-y-1.5 rounded-md border border-border bg-panel-2 p-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (nameOk && !busy) void decide("APPROVED");
              }}
            >
              <p className="text-[10px] font-semibold uppercase tracking-wide text-subtle">Approve & sign</p>
              <p className="text-2xs leading-relaxed text-muted">“{info.signing.statement}”</p>
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder={info.signing.name}
                aria-label={`Type your full name (${info.signing.name}) to sign`}
                autoComplete="off"
                spellCheck={false}
              />
              <p className="text-[10px] text-subtle">Type your full name exactly as {info.signing.name} — this is your electronic signature on this version.</p>
              <Button type="submit" size="xs" variant="primary" disabled={busy || !nameOk} className="w-full">
                {busy ? <><Spinner /> Signing…</> : <><PenLine /> Approve & sign</>}
              </Button>
            </form>
          )}
          <div className="flex gap-1">
            <Button size="xs" variant="secondary" disabled={busy} onClick={() => decide("CHANGES_REQUESTED")}>
              Request changes
            </Button>
            <Button size="xs" variant="danger-ghost" disabled={busy} onClick={() => decide("REJECTED")}>
              <ThumbsDown /> Reject
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Thread({ root, replies, active, onLocate, reload, canComment, versionId }: { root: C; replies: C[]; active: boolean; onLocate: () => void; reload: () => void; canComment: boolean; versionId: string }) {
  const [reply, setReply] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const ui = useEditorUI();
  const { canAccept } = useAccepted();
  const accept = async (reason: string) => {
    try {
      await api(`/api/versions/${versionId}/findings`, { method: "POST", json: { commentIds: [root.id], reason } });
      await loadAccepted(versionId);
      setAccepting(false);
      void refreshFlow();
      reload();
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    }
  };
  const setStatus = async (status: string) => {
    await api(`/api/comments/${root.id}`, { method: "PATCH", json: { status } });
    reload();
  };
  return (
    <div className={cn("border-b border-border p-3", active && "bg-purple-500/5")}>
      <Msg c={root} />
      <div className="mt-1.5 flex flex-wrap items-center gap-0.5 pl-7">
        {root.anchor && (
          <Button size="xs" variant="ghost" onClick={onLocate}>
            <MapPin /> Locate
          </Button>
        )}
        {canComment && (
          <>
            {root.status === "OPEN" || root.status === "REOPENED" ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => setStatus("RESOLVED")}>
                  <Check /> Resolve
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setStatus("REJECTED")}>
                  <X /> Won’t fix
                </Button>
                {root.acceptable && canAccept && (
                  <Button size="xs" variant="ghost" title="Intended: close it and do not report it again in this project" onClick={() => setAccepting(!accepting)} aria-expanded={accepting}>
                    <ShieldCheck /> Accept as intended
                  </Button>
                )}
              </>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => setStatus("REOPENED")}>
                <RotateCcw /> Reopen
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => setReply(!reply)}>
              <CornerDownRight /> Reply
            </Button>
          </>
        )}
        {root.status !== "OPEN" && <StatusBadge status={root.status} className="ml-auto" />}
      </div>
      {accepting && (
        <div className="mt-2 pl-7">
          <AcceptBox onAccept={accept} onCancel={() => setAccepting(false)} />
        </div>
      )}
      {replies.length > 0 && (
        <div className="mt-2 space-y-2 border-l-2 border-border pl-3">
          {replies.map((r) => (
            <Msg key={r.id} c={r} />
          ))}
        </div>
      )}
      {reply && (
        <Composer
          compact
          placeholder="Reply…"
          onCancel={() => setReply(false)}
          onSubmit={async (body, mentions) => {
            await api(`/api/versions/${versionId}/comments`, { method: "POST", json: { body, parentId: root.id, pageId: root.pageId, mentions } });
            setReply(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

const SEVERITY: Record<string, string> = {
  Error: "bg-danger-soft text-danger",
  Warning: "bg-warning-soft text-warning",
  Suggestion: "bg-accent-soft text-accent",
  Note: "bg-hover text-muted",
};

/** AI reviewer comments: "Error · Safety\nTitle\n\nDetail\n\nSuggestion: …\n\nReference: …" */
function BotBody({ body }: { body: string }) {
  const [head, ...rest] = body.split("\n");
  const m = /^(Error|Warning|Suggestion|Note) · (.+)$/.exec(head);
  if (!m) return <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{body}</p>;
  const text = rest.join("\n");
  const [title, ...paras] = text.split("\n\n");
  return (
    <div className="space-y-1.5 text-xs leading-relaxed">
      <p className="flex flex-wrap items-center gap-1">
        <span className={cn("rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide", SEVERITY[m[1]])}>{m[1]}</span>
        <span className="text-2xs text-muted">{m[2]}</span>
      </p>
      <p className="whitespace-pre-wrap break-words font-medium">{title}</p>
      {paras.map((p, i) =>
        p.startsWith("Suggestion: ") ? (
          <p key={i} className="whitespace-pre-wrap break-words rounded-md border border-success/25 bg-success-soft px-2 py-1 text-success">
            <span className="font-semibold">Suggestion: </span>
            {p.slice(12)}
          </p>
        ) : p.startsWith("Reference: ") ? (
          <p key={i} className="text-2xs text-subtle">
            {p}
          </p>
        ) : (
          <p key={i} className="whitespace-pre-wrap break-words text-muted">
            {p}
          </p>
        ),
      )}
    </div>
  );
}

function Msg({ c }: { c: C }) {
  return (
    <div className="flex gap-2">
      {c.author.bot ? (
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-purple-500/15 text-purple-600 dark:text-purple-300" aria-hidden>
          <Bot className="size-3" />
        </span>
      ) : (
        <Avatar name={c.author.name} size={20} />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="text-xs font-medium">{c.author.name}</span>
          {c.author.bot && (
            <Badge tone="purple" className="!h-4">
              AI
            </Badge>
          )}
          {c.imported && (
            <span title={`${c.imported.email ? `${c.imported.email} · ` : ""}from ${c.imported.from} · imported by ${c.imported.by}`}>
              <Badge tone="accent" className="!h-4">
                {c.imported.from}
              </Badge>
            </span>
          )}
          <span className="text-2xs text-subtle" title={fmtDate(c.createdAt)}>
            {relTime(c.createdAt)}
          </span>
          {c.anchor && !c.parentId && (
            <Badge tone="purple" className="!h-4">
              {c.anchor.type}
            </Badge>
          )}
        </div>
        {c.author.bot ? <BotBody body={c.body} /> : <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">{highlightMentions(c.body)}</p>}
      </div>
    </div>
  );
}

function highlightMentions(s: string) {
  return s.split(/(@[\w.-]+(?: [\w.-]+)?)/g).map((part, i) =>
    part.startsWith("@") ? (
      <span key={i} className="rounded bg-accent-soft px-0.5 text-accent">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function Composer({ onSubmit, onCancel, placeholder, compact }: { onSubmit: (body: string, mentions: string[]) => Promise<void>; onCancel: () => void; placeholder: string; compact?: boolean }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [mentions, setMentions] = useState<{ id: string; name: string }[]>([]);
  const [sugg, setSugg] = useState<{ id: string; name: string; email: string }[]>([]);
  const ui = useEditorUI();
  const taRef = useRef<HTMLTextAreaElement>(null);
  // focus after the canvas pointer event that opened the composer has finished (it refocuses the canvas)
  useEffect(() => {
    const t = setTimeout(() => taRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    const m = /@([\w.-]*)$/.exec(body);
    if (!m) return setSugg([]);
    const t = setTimeout(() => {
      api<{ users: { id: string; name: string; email: string }[] }>(`/api/users?q=${encodeURIComponent(m[1])}`)
        .then((j) => setSugg(j.users.slice(0, 6)))
        .catch(() => setSugg([]));
    }, 150);
    return () => clearTimeout(t);
  }, [body]);
  const submit = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      await onSubmit(body.trim(), mentions.filter((m) => body.includes("@" + m.name)).map((m) => m.id));
      setBody("");
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cn("relative space-y-1.5", compact ? "mt-2 pl-7" : "border-b border-border bg-panel-2 p-3")}>
      <Textarea
        ref={taRef}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={placeholder}
        rows={compact ? 2 : 3}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
          if (e.key === "Escape") onCancel();
        }}
      />
      {sugg.length > 0 && (
        <ul className="absolute z-20 w-56 rounded-md border border-border bg-panel p-1 shadow-pop">
          {sugg.map((u) => (
            <li key={u.id}>
              <button
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-hover"
                onClick={() => {
                  setBody((b) => b.replace(/@([\w.-]*)$/, "@" + u.name + " "));
                  setMentions((m) => [...m, { id: u.id, name: u.name }]);
                  setSugg([]);
                }}
              >
                <Avatar name={u.name} size={16} />
                <span className="truncate">{u.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="primary" disabled={busy || !body.trim()} onClick={submit}>
          {busy ? <Spinner /> : "Comment"}
        </Button>
      </div>
    </div>
  );
}

export function AiReviewBox({ versionId, onDone }: { versionId: string; onDone: () => void }) {
  const v = useEditor((s) => s.version);
  const openAi = useEditor((s) => s.flow?.openAiComments ?? 0);
  const aiHidden = useEditor((s) => s.aiHidden);
  const [clearing, setClearing] = useState(false);
  const [st, setSt] = useState<AiStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ui = useEditorUI();
  const wasRunning = useRef(false);
  const load = useCallback(async () => {
    try {
      const j = await api<AiStatus>(`/api/versions/${versionId}/ai-review`);
      setSt(j);
      if (wasRunning.current && !j.running) onDone();
      wasRunning.current = j.running;
    } catch {
      setSt(null);
    }
  }, [versionId, onDone]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!st?.running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [st?.running, load]);
  if (!st || !st.enabled || (!st.last && !st.running && !st.canRun)) return null;
  const run = async () => {
    setBusy(true);
    try {
      await ui.saveNow();
      await api(`/api/versions/${versionId}/ai-review`, { method: "POST" });
      wasRunning.current = true;
      setSt((x) => (x ? { ...x, running: true } : x));
      ui.toast("AI review started — findings arrive as comments");
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const l = st.last;
  return (
    <div className="border-b border-border bg-purple-500/[0.04] p-3">
      <div className="flex items-center gap-2">
        <Sparkles className="size-3.5 text-purple-600 dark:text-purple-300" />
        <span className="text-xs font-semibold">AI reviewer</span>
        {st.running ? (
          <span className="flex items-center gap-1 text-2xs text-muted">
            <Spinner /> checking…
          </span>
        ) : l ? (
          <span className="truncate text-2xs text-muted" title={fmtDate(l.at)}>
            {l.status === "FAILED" ? "failed" : `${l.findings} finding${l.findings === 1 ? "" : "s"}`} · {relTime(l.at)}
          </span>
        ) : null}
        {st.canRun && (
          <Button size="xs" variant="secondary" className="ml-auto" disabled={busy || st.running} onClick={run} title={st.model ? `Rule checks + ${st.model}` : "Rule checks (AI model not configured)"}>
            {l ? "Run again" : "Run AI review"}
          </Button>
        )}
      </div>
      {l && !st.running && (
        <>
          {l.status === "DONE" && l.findings > 0 && (
            <div className="mt-1.5 flex gap-1.5 text-[10px] font-semibold">
              {l.errors > 0 && <span className="rounded bg-danger-soft px-1.5 py-px text-danger">{l.errors} error{l.errors === 1 ? "" : "s"}</span>}
              {l.warnings > 0 && <span className="rounded bg-warning-soft px-1.5 py-px text-warning">{l.warnings} warning{l.warnings === 1 ? "" : "s"}</span>}
              {l.suggestions > 0 && <span className="rounded bg-accent-soft px-1.5 py-px text-accent">{l.suggestions} suggestion{l.suggestions === 1 ? "" : "s"}</span>}
            </div>
          )}
          {(l.summary || l.error) && (
            <button className="mt-1.5 flex w-full items-start gap-1 text-left text-2xs text-muted hover:text-fg" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
              {open ? <ChevronDown className="mt-0.5 size-3 shrink-0" /> : <ChevronRight className="mt-0.5 size-3 shrink-0" />}
              <span className={cn("whitespace-pre-wrap", !open && "line-clamp-2")}>{l.error ?? l.summary}</span>
            </button>
          )}
          {open && (
            <p className="mt-1 pl-4 text-[10px] text-subtle">
              {l.model ? `Rule checks + ${l.model}` : "Rule checks only"}
              {l.truncated ? " · project too large, the AI saw only part of it" : ""} · the designer resolves each finding (Resolve / Won’t fix with a reply).
            </p>
          )}
        </>
      )}
      {!st.running && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {openAi > 0 && v?.canComment && THREADS_OPEN.includes(v.status) && (
            <Button size="xs" variant="secondary" onClick={() => setClearing((x) => !x)} aria-expanded={clearing}>
              <Eraser /> Clear {openAi} open finding{openAi === 1 ? "" : "s"}…
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={() => setAiHidden(!aiHidden)} aria-pressed={aiHidden}>
            {aiHidden ? <Eye /> : <EyeOff />} {aiHidden ? "Show findings in comments" : "Hide findings from comments"}
          </Button>
        </div>
      )}
      {clearing && <ClearAiFindings count={openAi} onDone={() => setClearing(false)} />}
      <p className="mt-2 text-[10px] leading-relaxed text-subtle">
        Too many findings? Admins can turn the AI reviewer off, run it only on demand, or post errors only — Administration → General → AI reviewer.
      </p>
    </div>
  );
}

/** what this version changes against where it started — the "files changed" of a pull request */
export function VersionChanges({ versionId }: { versionId: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ base: string; total: number; summary: Record<string, number>; changes: Change[]; initial: boolean } | null>(null);
  const ui = useEditorUI();
  useEffect(() => {
    if (!open || data) return;
    api<NonNullable<typeof data>>(`/api/versions/${versionId}/changes`)
      .then(setData)
      .catch(() => setData({ base: "", total: 0, summary: {}, changes: [], initial: true }));
  }, [open, data, versionId]);
  return (
    <div className="border-b border-border px-3 py-2">
      <button className="flex w-full items-center gap-1 text-left text-xs font-semibold" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} Changes in this version
        {data && !data.initial && <span className="ml-auto text-2xs font-normal text-subtle">{data.total} vs {data.base}</span>}
      </button>
      {open && (!data ? <Spinner /> : data.initial ? <p className="mt-1 text-2xs text-subtle">First version — everything is new.</p> : <ChangeList changes={data.changes} onPick={(c) => locateChange(c, ui)} />)}
    </div>
  );
}

/** Resolve / won't-fix every listed thread with one note (posted on each thread for the record). */
function BulkClose({ versionId, ids, what, onCancel, onDone }: { versionId: string; ids: string[]; what: string; onCancel: () => void; onDone: () => void }) {
  const ui = useEditorUI();
  const [status, setStatus] = useState<"RESOLVED" | "REJECTED">("RESOLVED");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const before = useEditor((s) => s.flow?.status);
  const run = async () => {
    setBusy(true);
    try {
      const j = await api<{ closed: number; skipped: number; errors: string[] }>(`/api/versions/${versionId}/comments/close`, { method: "POST", json: { ids, status, note } });
      const f = await refreshFlow();
      const done = `${j.closed} thread${j.closed === 1 ? "" : "s"} ${status === "RESOLVED" ? "resolved" : "marked won’t fix"}`;
      const skipped = j.skipped ? ` · ${j.skipped} skipped${j.errors[0] ? `: ${j.errors[0]}` : ""}` : "";
      const next = f && f.status !== before && f.status === "APPROVED" ? ` — the version is approved. ${f.short}.` : "";
      ui.toast(`${done}${skipped}${next}`, { tone: j.skipped ? "error" : "success" });
      onDone();
    } catch (e) {
      ui.toast((e as Error).message, { tone: "error" });
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1.5 border-b border-border bg-panel-2 p-3">
      <p className="text-2xs text-muted">
        Close the {ids.length} {what} listed below in one go. Your note is posted on each thread, so the review record says why.
      </p>
      <div className="flex rounded-md border border-border p-0.5 text-2xs" role="radiogroup" aria-label="Close as">
        {(["RESOLVED", "REJECTED"] as const).map((k) => (
          <button key={k} role="radio" aria-checked={status === k} onClick={() => setStatus(k)} className={cn("flex-1 rounded px-2 py-0.5", status === k ? "bg-hover font-medium" : "text-subtle")}>
            {k === "RESOLVED" ? "Resolved" : "Won’t fix"}
          </button>
        ))}
      </div>
      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        placeholder={status === "RESOLVED" ? "e.g. Checked — correct as drawn" : "e.g. Accepted for v1; folio arrows get linked in the next revision"}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="primary" disabled={busy || !note.trim()} onClick={run}>
          {busy ? <Spinner /> : `${status === "RESOLVED" ? "Resolve" : "Close"} ${ids.length} thread${ids.length === 1 ? "" : "s"}`}
        </Button>
      </div>
    </div>
  );
}
