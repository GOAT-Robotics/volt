"use client";
import * as React from "react";
import { Building2, Lock, Mail, Search, ShieldCheck, Trash2, UserPlus, Users, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Avatar, Badge, Empty, Spinner, Table } from "@/components/ui/misc";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { PromptDialog, Section, UserSearch, useMutation } from "@/components/volt/common";
import { LockedSteps, StepsEditor } from "@/components/volt/ApprovalSteps";
import type { ProjectData } from "./ProjectView";

/**
 * Access & approvals of a project. One model for everyone:
 *  - roles (Administration → Roles) decide what a person may do — in every project they can see;
 *  - visibility decides who can see the project: everyone whose role opens projects, or (restricted)
 *    only the people on this list; external partners and guests always need to be on the list;
 *  - mandatory approval steps: the workspace's (locked here) plus this project's own.
 */
export function AccessTab({ data }: { data: ProjectData }) {
  const ax = data.access;
  const restricted = ax.visibility === "RESTRICTED";
  return (
    <div className="max-w-4xl space-y-4">
      <Visibility data={data} />
      <AccessList data={data} restricted={restricted} />
      <Approvals data={data} />
      <Section title="Your permissions" description="From your workspace role — the same in every project you can see.">
        <div className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-2xs text-muted">Roles:</span>
            {ax.myRoles.length ? ax.myRoles.map((r) => <Badge key={r} tone="accent">{r}</Badge>) : <Badge tone="warning">No role</Badge>}
          </div>
          <div className="flex flex-wrap gap-1">
            {ax.myPermissions.map((p) => (
              <Badge key={p}>{p}</Badge>
            ))}
          </div>
        </div>
      </Section>
    </div>
  );
}

function Visibility({ data }: { data: ProjectData }) {
  const [run, busy] = useMutation();
  const [confirm, setConfirm] = React.useState<"WORKSPACE" | "RESTRICTED" | null>(null);
  const cur = data.access.visibility;
  const can = data.perms.share && data.project.state === "ACTIVE";
  const Option = ({ v, icon, title, children }: { v: "WORKSPACE" | "RESTRICTED"; icon: React.ReactNode; title: string; children: React.ReactNode }) => (
    <button
      type="button"
      disabled={!can || busy}
      aria-pressed={cur === v}
      onClick={() => cur !== v && setConfirm(v)}
      className={cn(
        "flex flex-1 items-start gap-3 rounded-lg border p-3 text-left transition-colors",
        cur === v ? "border-accent bg-accent-soft/50 ring-1 ring-accent/30" : "border-border",
        can && cur !== v && "hover:bg-hover",
        !can && cur !== v && "opacity-60",
      )}
    >
      <span className={cn("mt-0.5 rounded-md p-1.5 [&_svg]:size-4", cur === v ? "bg-accent text-white" : "bg-panel-2 text-muted")}>{icon}</span>
      <span>
        <span className="block text-xs font-semibold">{title}</span>
        <span className="block text-2xs text-muted">{children}</span>
      </span>
    </button>
  );
  return (
    <Section title="Who can see this project" description={can ? "What each person may do comes from their workspace role." : "Changing this needs the “Restrict access” permission."}>
      <div className="flex flex-col gap-2 p-4 sm:flex-row">
        <Option v="WORKSPACE" icon={<Building2 />} title="Everyone in the workspace">
          All {data.access.workspaceAudience || ""} members whose role opens projects, plus anyone on the list below.
        </Option>
        <Option v="RESTRICTED" icon={<Lock />} title="Restricted">
          Only the people on the list below and workspace admins. Use for confidential customer work.
        </Option>
      </div>
      {confirm && (
        <PromptDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={confirm === "RESTRICTED" ? "Restrict this project?" : "Open this project to the workspace?"}
          description={
            confirm === "RESTRICTED"
              ? "Only the people on its access list and workspace admins will see it. You and everyone with an open review assignment are added to the list so nobody loses work in progress."
              : "Every workspace member whose role opens projects will see it. Their roles decide what they can do."
          }
          confirmLabel={confirm === "RESTRICTED" ? "Restrict" : "Open to workspace"}
          onConfirm={async () => {
            if (await run(() => api(`/api/projects/${data.project.id}`, { method: "PATCH", json: { visibility: confirm } }), confirm === "RESTRICTED" ? "Project restricted" : "Project visible to the workspace")) setConfirm(null);
          }}
        />
      )}
    </Section>
  );
}

function AccessList({ data, restricted }: { data: ProjectData; restricted: boolean }) {
  const [run] = useMutation();
  const [adding, setAdding] = React.useState(false);
  const [remove, setRemove] = React.useState<{ userId: string; name: string } | null>(null);
  const pid = data.project.id;
  // on a workspace project the list only matters for people outside the organization
  const list = restricted ? data.members : data.members.filter((m) => m.external || m.isGuest || !m.roles.length);
  const others = data.members.length - list.length;
  return (
    <Section
      title={restricted ? "People with access" : "External partners & guests"}
      description={
        restricted
          ? "Only these people (and workspace admins) can see this project. Adding someone grants no extra permissions."
          : `Organization members see this project through their role. External partners and guests only see projects they are added to here.${others ? ` ${others} organization member${others === 1 ? " is" : "s are"} also listed — that matters once the project is restricted.` : ""}`
      }
      actions={
        data.perms.share && (
          <Button size="xs" variant="primary" onClick={() => setAdding(true)}>
            <UserPlus /> {restricted ? "Add person" : "Add partner or guest"}
          </Button>
        )
      }
    >
      {list.length === 0 ? (
        <Empty icon={<Users />} title={restricted ? "Nobody listed" : "No external people"}>
          {restricted ? "Only workspace admins see this project." : "Add an external partner or guest reviewer to give them this project."}
        </Empty>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.userId}>
                  <td>
                    <span className="flex items-center gap-2">
                      <Avatar name={m.name} size={20} />
                      <span>
                        <span className="block text-xs font-medium">
                          {m.name} {m.isGuest && <Badge tone="warning">Guest</Badge>} {m.external && <Badge tone="purple">External</Badge>} {m.disabled && <Badge tone="danger">Disabled</Badge>}
                        </span>
                        <span className="block text-2xs text-muted">{m.email}</span>
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className="flex flex-wrap gap-1">{m.roles.length ? m.roles.map((r) => <Badge key={r}>{r}</Badge>) : <Badge tone="warning">No role — can only see</Badge>}</span>
                  </td>
                  <td>
                    {data.perms.share && (
                      <Button size="icon-sm" variant="danger-ghost" aria-label={`Remove ${m.name}`} onClick={() => setRemove({ userId: m.userId, name: m.name })}>
                        <Trash2 />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {adding && <AddPersonDialog projectId={pid} restricted={restricted} exclude={data.members.map((m) => m.userId)} onClose={() => setAdding(false)} />}
      {remove && (
        <PromptDialog
          open
          danger
          onOpenChange={(o) => !o && setRemove(null)}
          title={`Remove ${remove.name}?`}
          description={restricted ? "They will no longer see this project. Their comments and completed decisions remain in the record." : "They will no longer see this project unless their role opens workspace projects."}
          confirmLabel="Remove"
          onConfirm={async () => {
            if (await run(() => api(`/api/projects/${pid}/members/${remove.userId}`, { method: "DELETE" }), "Removed")) setRemove(null);
          }}
        />
      )}
    </Section>
  );
}

function AddPersonDialog({ projectId, restricted, exclude, onClose }: { projectId: string; restricted: boolean; exclude: string[]; onClose: () => void }) {
  const [run, busy] = useMutation();
  const [mode, setMode] = React.useState<"search" | "email">("search");
  const [user, setUser] = React.useState<{ id: string; name: string; email: string } | null>(null);
  const [email, setEmail] = React.useState("");
  const submit = async () => {
    const json = mode === "search" ? { userId: user?.id } : { email };
    if (await run(() => api(`/api/projects/${projectId}/members`, { method: "POST", json }), "Access given")) onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={restricted ? "Give access to this project" : "Add a partner or guest"} description="What they can do comes from their workspace role (or, for external partners, the role an admin gave them).">
        <div className="space-y-3">
          <div className="flex gap-1 rounded-md border border-border bg-panel-2 p-0.5 text-2xs" role="tablist">
            {(["search", "email"] as const).map((m) => (
              <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={cn("flex h-6 flex-1 items-center justify-center gap-1 rounded font-medium", mode === m ? "bg-panel shadow-sm" : "text-muted")}>
                {m === "search" ? <Search className="size-3" /> : <Mail className="size-3" />} {m === "search" ? "Existing person" : "Invite guest by email"}
              </button>
            ))}
          </div>
          {mode === "search" ? (
            user ? (
              <div className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-xs">
                <Avatar name={user.name} size={20} /> <span className="font-medium">{user.name}</span> <span className="text-muted">{user.email}</span>
                <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setUser(null)}>
                  Change
                </Button>
              </div>
            ) : (
              <UserSearch autoFocus onPick={setUser} exclude={exclude} />
            )
          ) : (
            <Field label="Email address" hint="People outside your organization get guest-reviewer access (comment only) unless an admin gives them a role.">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" autoFocus />
            </Field>
          )}
          <p className="flex items-start gap-2 rounded-md border border-border bg-panel-2 px-3 py-2 text-2xs text-muted">
            <KeyRound className="mt-0.5 size-3 shrink-0" /> Permissions are never set per project. Change a person’s role under Administration → Members.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy || (mode === "search" ? !user : !/^\S+@\S+\.\S+$/.test(email))}>
            {busy && <Spinner />} Give access
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Approvals({ data }: { data: ProjectData }) {
  const [run, busy] = useMutation();
  const ax = data.access;
  const none = !ax.workspaceSteps.length && !ax.projectSteps.length;
  return (
    <Section
      title={
        <span className="flex items-center gap-1.5">
          <ShieldCheck className="size-3.5 text-accent" /> Required approvals
        </span>
      }
      description={`Added to every review of this project automatically; the submitter cannot remove or skip them. One approval per step is needed, from any of its people, besides the policy minimum of ${data.policy.minApprovals} approvals.`}
    >
      <LockedSteps steps={ax.workspaceSteps} note="workspace rule — set by an admin" />
      {data.perms.manage ? (
        <div className={cn(ax.workspaceSteps.length > 0 && "border-t border-border")}>
          <p className="px-4 pt-2.5 text-2xs font-medium text-muted">This project’s own steps</p>
          <StepsEditor
            steps={ax.projectSteps}
            busy={busy}
            emptyHint="No extra steps for this project. Add one for a customer or safety sign-off that every version of this project needs."
            onSave={async (steps) => !!(await run(() => api(`/api/projects/${data.project.id}`, { method: "PATCH", json: { approvalSteps: steps } }), "Approval steps saved"))}
          />
        </div>
      ) : (
        <>
          <LockedSteps steps={ax.projectSteps} note="this project" />
          {none && <p className="px-4 py-3 text-2xs text-muted">No mandatory approval steps — the reviewers the submitter picks decide.</p>}
        </>
      )}
    </Section>
  );
}
