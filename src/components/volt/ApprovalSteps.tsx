"use client";
import * as React from "react";
import { Lock, Plus, Save, ShieldCheck, Trash2, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, Badge, Spinner } from "@/components/ui/misc";
import { UserSearch } from "@/components/volt/common";
import { cn } from "@/lib/utils";

export type StepPerson = { id: string; name: string; /** still an active member whose role may approve */ ok: boolean };
export type EditableStep = { id: string; name: string; people: StepPerson[] };

/** read-only list of mandatory steps (the workspace's, as a project sees them) */
export function LockedSteps({ steps, note }: { steps: EditableStep[]; note: string }) {
  if (!steps.length) return null;
  return (
    <ul className="divide-y divide-border">
      {steps.map((s) => (
        <li key={s.id} className="flex items-start gap-3 px-4 py-2.5">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-subtle" aria-label="Locked" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium">
              {s.name} <span className="font-normal text-subtle">· {note}</span>
            </p>
            <People people={s.people} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function People({ people, onRemove }: { people: StepPerson[]; onRemove?: (id: string) => void }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {people.map((p, i) => (
        <React.Fragment key={p.id}>
          {i > 0 && <span className="text-2xs text-subtle">or</span>}
          <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full border px-1.5 text-2xs", p.ok ? "border-border" : "border-danger/30 bg-danger-soft text-danger")} title={p.ok ? undefined : "No longer an active member whose role may approve"}>
            <Avatar name={p.name} size={16} />
            {p.name}
            {!p.ok && <TriangleAlert className="size-3" />}
            {onRemove && (
              <button onClick={() => onRemove(p.id)} className="rounded-full text-subtle hover:text-danger" aria-label={`Remove ${p.name}`}>
                <X className="size-3" />
              </button>
            )}
          </span>
        </React.Fragment>
      ))}
    </div>
  );
}

/**
 * Editor for mandatory approval steps: each step has a name and the people who may give it; any one
 * of them approving satisfies the step. Saved as {id, name, userIds}[].
 */
export function StepsEditor({ steps, onSave, busy, emptyHint }: { steps: EditableStep[]; onSave: (steps: { id: string; name: string; userIds: string[] }[]) => Promise<boolean | void>; busy?: boolean; emptyHint: string }) {
  const [draft, setDraft] = React.useState<EditableStep[]>(steps);
  React.useEffect(() => setDraft(steps), [steps]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(steps);
  const set = (i: number, p: Partial<EditableStep>) => setDraft((d) => d.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const valid = draft.every((s) => s.name.trim() && s.people.length);
  return (
    <div>
      {draft.length === 0 ? (
        <p className="flex items-center gap-2 px-4 py-3 text-2xs text-muted">
          <ShieldCheck className="size-3.5" /> {emptyHint}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {draft.map((s, i) => (
            <li key={s.id} className="space-y-1.5 px-4 py-3">
              <div className="flex items-center gap-2">
                <Badge tone="accent">Step {i + 1}</Badge>
                <Input value={s.name} onChange={(e) => set(i, { name: e.target.value })} placeholder="e.g. Electrical lead, Safety sign-off" className="h-7 max-w-xs text-xs" aria-label={`Name of step ${i + 1}`} maxLength={80} />
                <Button size="icon-sm" variant="danger-ghost" className="ml-auto" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))} aria-label={`Remove step ${s.name || i + 1}`}>
                  <Trash2 />
                </Button>
              </div>
              <People people={s.people} onRemove={(id) => set(i, { people: s.people.filter((p) => p.id !== id) })} />
              <div className="max-w-sm">
                <UserSearch role="approve" placeholder="Add an approver (role must allow approving)…" exclude={s.people.map((p) => p.id)} onPick={(u) => set(i, { people: [...s.people, { id: u.id, name: u.name, ok: true }] })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2 border-t border-border px-4 py-2">
        <Button size="xs" variant="secondary" onClick={() => setDraft((d) => [...d, { id: `new-${Date.now()}`, name: "", people: [] }])} disabled={draft.length >= 10}>
          <Plus /> Add step
        </Button>
        {dirty && (
          <>
            <Button size="xs" variant="ghost" onClick={() => setDraft(steps)}>
              Discard
            </Button>
            <Button
              size="xs"
              variant="primary"
              disabled={busy || !valid}
              title={valid ? undefined : "Every step needs a name and at least one approver"}
              onClick={async () => {
                const ok = await onSave(draft.map((s) => ({ id: s.id.startsWith("new-") ? "" : s.id, name: s.name.trim(), userIds: s.people.map((p) => p.id) })));
                if (ok === false) return;
              }}
            >
              {busy ? <Spinner /> : <Save />} Save approval steps
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
