"use client";
import * as React from "react";
import { Check, ChevronDown, Minus, MoreHorizontal, Pencil, Plus, Save, ShieldCheck, Trash2, UserCheck, X, Building2, Lock, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { Avatar, Badge, Checkbox, Spinner } from "@/components/ui/misc";
import { Menu, MenuCheckbox, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { PromptDialog, Section, UserSearch, useMutation } from "@/components/volt/common";
import { StepsEditor } from "@/components/volt/ApprovalSteps";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { ASSIGNABLE_ROLES, CUSTOM_ALLOWED, INTERNAL_ALLOWED, PERMISSION_GROUPS, ROLE_ACTIONS, ROLE_DESCRIPTION, ROLE_LABEL, customRoleToken, type Action, type Role, type RoleAudience } from "@/lib/roles";
import type { AdminData } from "./AdminView";

type CRole = AdminData["customRoles"][number];
const allowed = (a: RoleAudience) => (a === "INTERNAL" ? INTERNAL_ALLOWED : CUSTOM_ALLOWED);

/* ------------------------------------------------------------------ */
/* Roles & permissions                                                  */
/* ------------------------------------------------------------------ */

/**
 * The permission matrix: every permission (rows) against every role (columns). Built-in roles are
 * fixed; custom roles are edited in place and saved together.
 */
export function RolesTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const [drafts, setDrafts] = React.useState<Record<string, string[]>>({});
  const [creating, setCreating] = React.useState(false);
  const [editing, setEditing] = React.useState<CRole | null>(null);
  const [del, setDel] = React.useState<CRole | null>(null);
  const custom = data.customRoles;
  const actionsOf = (r: CRole) => drafts[r.id] ?? r.actions;
  const dirty = Object.keys(drafts).filter((id) => {
    const r = custom.find((x) => x.id === id);
    return r && [...drafts[id]].sort().join() !== [...r.actions].sort().join();
  });
  const toggle = (r: CRole, a: Action, on: boolean) => setDrafts((d) => ({ ...d, [r.id]: on ? [...new Set([...actionsOf(r), a])] : actionsOf(r).filter((x) => x !== a) }));
  const saveAll = async () => {
    for (const id of dirty) {
      const ok = await run(() => api(`/api/admin/roles/${id}`, { method: "PATCH", json: { actions: drafts[id] } }), undefined, { refresh: false });
      if (!ok) return;
    }
    await run(async () => setDrafts({}), `${dirty.length} role${dirty.length === 1 ? "" : "s"} saved`);
  };
  const cols = ASSIGNABLE_ROLES.length + custom.length;
  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        <Principle icon={<KeyRound />} title="Roles decide what people can do">
          Assigned once, under Members — and the same in every project. No per-project permissions.
        </Principle>
        <Principle icon={<Building2 />} title="Projects are visible workspace-wide">
          Everyone whose role includes “View projects” sees every project, unless it is restricted.
        </Principle>
        <Principle icon={<Lock />} title="Restricted projects narrow, never grant">
          A restricted project is seen only by the people on its list (and admins); their role still decides what they do.
        </Principle>
      </div>
      <Section
        title="Roles & permissions"
        description="Built-in roles are fixed. Custom roles for organization members can hold any permission except workspace administration; roles for external partners only what partners may do in projects assigned to them."
        actions={
          <>
            {dirty.length > 0 && (
              <>
                <Button size="xs" variant="ghost" onClick={() => setDrafts({})}>
                  Discard
                </Button>
                <Button size="xs" variant="primary" disabled={busy} onClick={saveAll}>
                  {busy ? <Spinner /> : <Save />} Save {dirty.length} role{dirty.length === 1 ? "" : "s"}
                </Button>
              </>
            )}
            <Button size="xs" variant="secondary" onClick={() => setCreating(true)}>
              <Plus /> New role
            </Button>
          </>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-panel">
              <tr className="[&_th]:border-b [&_th]:border-border [&_th]:px-2 [&_th]:py-2 [&_th]:align-bottom">
                <th className="min-w-64 text-left text-2xs font-medium text-subtle">Permission</th>
                {ASSIGNABLE_ROLES.map((r) => (
                  <th key={r} className="w-24 text-center" title={ROLE_DESCRIPTION[r]}>
                    <span className="block text-2xs font-semibold">{ROLE_LABEL[r].replace("Workspace admin", "Admin")}</span>
                    <span className="block text-[10px] font-normal text-subtle">built-in</span>
                  </th>
                ))}
                {custom.map((r) => (
                  <th key={r.id} className={cn("w-28 text-center", dirty.includes(r.id) && "bg-accent-soft/50")}>
                    <Menu>
                      <MenuTrigger asChild>
                        <button className="mx-auto flex max-w-28 items-center gap-0.5 rounded px-1 text-2xs font-semibold hover:bg-hover" title={r.description || r.name}>
                          <span className="truncate">{r.name}</span> <ChevronDown className="size-3 shrink-0 text-subtle" />
                        </button>
                      </MenuTrigger>
                      <MenuContent align="center">
                        <MenuItem onSelect={() => setEditing(r)}>
                          <Pencil /> Rename / describe
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem danger disabled={r.users > 0} onSelect={() => setDel(r)}>
                          <Trash2 /> {r.users ? `In use by ${r.users}` : "Delete role"}
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                    <span className="mt-0.5 flex items-center justify-center gap-1">
                      <Badge tone={r.audience === "INTERNAL" ? "accent" : "purple"} className="h-4 px-1 text-[10px]">
                        {r.audience === "INTERNAL" ? "Members" : "External"}
                      </Badge>
                      <span className="text-[10px] font-normal text-subtle">{r.users}</span>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_GROUPS.map((g) => (
                <React.Fragment key={g.group}>
                  <tr>
                    <td colSpan={cols + 1} className="bg-panel-2 px-2 py-1 text-2xs font-semibold uppercase tracking-wide text-muted">
                      {g.group}
                    </td>
                  </tr>
                  {g.items.map((p) => (
                    <tr key={p.id} className="border-b border-border last:border-b-0 hover:bg-panel-2/60 [&_td]:px-2 [&_td]:py-1.5">
                      <td>
                        <span className="block font-medium">{p.label}</span>
                        <span className="block text-2xs text-subtle">{p.hint}</span>
                      </td>
                      {ASSIGNABLE_ROLES.map((r) => (
                        <td key={r} className="text-center">
                          {ROLE_ACTIONS[r].includes(p.id) ? <Check className="mx-auto size-3.5 text-success" aria-label="Allowed" /> : <Minus className="mx-auto size-3 text-border" aria-label="Not allowed" />}
                        </td>
                      ))}
                      {custom.map((r) => {
                        const can = allowed(r.audience).has(p.id);
                        return (
                          <td key={r.id} className={cn("text-center", dirty.includes(r.id) && "bg-accent-soft/30")}>
                            {can ? (
                              <Checkbox className="mx-auto" checked={actionsOf(r).includes(p.id)} disabled={p.id === "project.view"} onCheckedChange={(c) => toggle(r, p.id, c === true)} aria-label={`${p.label} for ${r.name}`} />
                            ) : (
                              <span className="text-[10px] text-subtle" title={r.audience === "EXTERNAL" ? "Never for external partners" : "Only the Admin role"}>
                                n/a
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      {creating && <NewRoleDialog data={data} onClose={() => setCreating(false)} />}
      {editing && <EditRoleDialog role={editing} onClose={() => setEditing(null)} />}
      {del && (
        <PromptDialog
          open
          danger
          onOpenChange={(o) => !o && setDel(null)}
          title={`Delete role “${del.name}”?`}
          description="Nobody has this role. This cannot be undone."
          confirmLabel="Delete role"
          onConfirm={async () => {
            if (await run(() => api(`/api/admin/roles/${del.id}`, { method: "DELETE" }), "Role deleted")) setDel(null);
          }}
        />
      )}
    </div>
  );
}

function Principle({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5 rounded-lg border border-border bg-panel p-3">
      <span className="mt-0.5 h-fit rounded-md bg-accent-soft p-1.5 text-accent [&_svg]:size-3.5">{icon}</span>
      <span>
        <span className="block text-xs font-semibold">{title}</span>
        <span className="block text-2xs text-muted">{children}</span>
      </span>
    </div>
  );
}

function NewRoleDialog({ data, onClose }: { data: AdminData; onClose: () => void }) {
  const [run, busy] = useMutation();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [audience, setAudience] = React.useState<RoleAudience>("INTERNAL");
  const [from, setFrom] = React.useState("VIEWER");
  const base = (): string[] => {
    if (from.startsWith("custom:")) return data.customRoles.find((r) => r.id === from.slice(7))?.actions ?? [];
    return ROLE_ACTIONS[from as keyof typeof ROLE_ACTIONS] ?? [];
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New role" description="Start from an existing role and adjust its permissions in the matrix.">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const actions = [...new Set(["project.view", ...base()])].filter((a) => allowed(audience).has(a as Action));
            if (await run(() => api("/api/admin/roles", { method: "POST", json: { name, description, audience, actions } }), `Role “${name}” created`)) onClose();
          }}
        >
          <Field label="Name *">
            <Input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Lead designer, Customer reviewer" maxLength={60} />
          </Field>
          <Field label="Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
          </Field>
          <fieldset>
            <legend className="mb-1 text-2xs font-medium text-muted">For</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["INTERNAL", "EXTERNAL"] as const).map((a) => (
                <button key={a} type="button" aria-pressed={audience === a} onClick={() => setAudience(a)} className={cn("rounded-md border p-2 text-left", audience === a ? "border-accent bg-accent-soft/50" : "border-border hover:bg-hover")}>
                  <span className="block text-xs font-medium">{a === "INTERNAL" ? "Organization members" : "External partners"}</span>
                  <span className="block text-2xs text-muted">{a === "INTERNAL" ? "Any permission except administering the workspace" : "Only work on projects assigned to them"}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <Field label="Start from">
            <NativeSelect value={from} onChange={(e) => setFrom(e.target.value)}>
              {ASSIGNABLE_ROLES.filter((r) => r !== "ADMIN").map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]} (built-in)
                </option>
              ))}
              {data.customRoles.map((r) => (
                <option key={r.id} value={customRoleToken(r.id)}>
                  {r.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
              {busy && <Spinner />} Create role
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditRoleDialog({ role, onClose }: { role: CRole; onClose: () => void }) {
  const [run, busy] = useMutation();
  const [name, setName] = React.useState(role.name);
  const [description, setDescription] = React.useState(role.description);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Edit “${role.name}”`}>
        <div className="space-y-3">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
          </Field>
          <Field label="Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim()} onClick={async () => (await run(() => api(`/api/admin/roles/${role.id}`, { method: "PATCH", json: { name, description } }), "Role saved")) && onClose()}>
            {busy && <Spinner />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** custom roles for organization members, in the Members table */
export function CustomRolePicker({ roles, options, who, disabled, onChange }: { roles: Role[]; options: CRole[]; who: string; disabled?: boolean; onChange: (r: Role[]) => void }) {
  const mine = options.filter((o) => roles.includes(customRoleToken(o.id)));
  return (
    <Menu>
      <MenuTrigger asChild>
        <button disabled={disabled} className="flex h-6 max-w-40 items-center gap-1 rounded-md border border-border px-1.5 text-2xs hover:bg-hover" aria-label={`Custom roles for ${who}`}>
          <span className="truncate">{mine.length ? mine.map((m) => m.name).join(", ") : <span className="text-subtle">None</span>}</span>
          <MoreHorizontal className="ml-auto size-3 shrink-0 text-subtle" />
        </button>
      </MenuTrigger>
      <MenuContent align="end">
        {options.map((o) => {
          const t = customRoleToken(o.id);
          return (
            <MenuCheckbox key={o.id} checked={roles.includes(t)} onCheckedChange={(c) => onChange(c ? [...roles, t] : roles.filter((r) => r !== t))} onSelect={(e) => e.preventDefault()}>
              {o.name}
            </MenuCheckbox>
          );
        })}
      </MenuContent>
    </Menu>
  );
}

/* ------------------------------------------------------------------ */
/* Approval rules                                                       */
/* ------------------------------------------------------------------ */

export function ApprovalRulesTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const rules = data.approvalRules;
  const [reviewers, setReviewers] = React.useState(rules.defaultReviewers);
  React.useEffect(() => setReviewers(rules.defaultReviewers), [rules.defaultReviewers]);
  const reviewersDirty = reviewers.map((r) => r.id).join() !== rules.defaultReviewers.map((r) => r.id).join();
  const save = (steps: { id: string; name: string; userIds: string[] }[], defaultReviewers: string[]) => run(() => api("/api/admin/approval-rules", { method: "PUT", json: { steps, defaultReviewers } }), "Approval rules saved");
  const curSteps = rules.steps.map((s) => ({ id: s.id, name: s.name, userIds: s.people.map((p) => p.id) }));
  const broken = rules.steps.filter((s) => s.people.every((p) => !p.ok));
  return (
    <div className="max-w-4xl space-y-4">
      <Section
        title={
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-accent" /> Mandatory approval steps
          </span>
        }
        description={`Added by Volt to every review in the workspace — the submitter can neither remove nor skip them, and a version is not released until each step has an approval. Each step needs one approval from any of its people (so one person on leave does not block a release). Authors never approve their own work${data.settings.approval.allowSelfApproval ? " unless self-approval is on" : ""}. Projects may add their own steps; they cannot remove these. The policy minimum of ${data.settings.approval.minApprovals} different approvers still applies.`}
      >
        {broken.length > 0 && (
          <p className="border-b border-border bg-danger-soft px-4 py-2 text-2xs text-danger">
            {broken.map((b) => `“${b.name}”`).join(", ")} {broken.length === 1 ? "has" : "have"} nobody left who may approve — every submission will be refused until you fix {broken.length === 1 ? "it" : "them"}.
          </p>
        )}
        <StepsEditor
          steps={rules.steps}
          busy={busy}
          emptyHint="No mandatory steps — the reviewers the submitter chooses decide. Add a step such as “Electrical lead” or “Safety sign-off” that every release must pass."
          onSave={async (steps) =>
            !!(await save(
              steps,
              rules.defaultReviewers.map((r) => r.id),
            ))
          }
        />
      </Section>
      <Section
        title={
          <span className="flex items-center gap-1.5">
            <UserCheck className="size-3.5 text-accent" /> Default reviewers
          </span>
        }
        description="Suggested in the submit dialog for every project. The submitter may remove them — use a mandatory step for anyone who must approve."
        actions={
          reviewersDirty && (
            <Button size="xs" variant="primary" disabled={busy} onClick={() => save(curSteps, reviewers.map((r) => r.id))}>
              {busy ? <Spinner /> : <Save />} Save
            </Button>
          )
        }
      >
        <div className="space-y-2 p-4">
          <div className="flex flex-wrap gap-1">
            {reviewers.length === 0 && <span className="text-2xs text-muted">None.</span>}
            {reviewers.map((r) => (
              <span key={r.id} className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border px-1.5 text-2xs">
                <Avatar name={r.name} size={16} /> {r.name}
                <button onClick={() => setReviewers((x) => x.filter((y) => y.id !== r.id))} className="text-subtle hover:text-danger" aria-label={`Remove ${r.name}`}>
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="max-w-sm">
            <UserSearch role="review" placeholder="Add a default reviewer…" exclude={reviewers.map((r) => r.id)} onPick={(u) => setReviewers((x) => [...x, { id: u.id, name: u.name }])} />
          </div>
        </div>
      </Section>
    </div>
  );
}
