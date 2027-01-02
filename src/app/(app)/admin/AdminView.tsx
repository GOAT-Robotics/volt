"use client";
import * as React from "react";
import Link from "next/link";
import { UserPlus, Trash2, Plus, Users, Save, Eraser, ScrollText, UserX, UserCheck } from "lucide-react";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Avatar, Badge, Checkbox, Empty, Spinner, Switch, Table, TabsContent, TabsList, TabsRoot, TabsTrigger } from "@/components/ui/misc";
import { api } from "@/lib/fetcher";
import { relTime } from "@/lib/utils";
import { ASSIGNABLE_ROLES as ROLES, ROLE_DESCRIPTION, ROLE_LABEL, type Role } from "@/lib/roles";
import type { WorkspaceSettings } from "@/lib/settings";
import { RELEASE_CHECKS, type CheckMode } from "@/core/release-checks";
import type { Styles, TitleBlockLogo } from "@/core/model";
import { logoDataUrl } from "@/core/logos";
import { toast } from "sonner";
import type { ProjectTemplateContent } from "@/lib/templates";
import { PromptDialog, Section, useMutation } from "@/components/volt/common";
import { StyleTemplatesTab, ProjectTemplatesTab } from "./AdminTemplates";
import { TitleBlockLayoutsTab } from "./AdminLayouts";
import { ExternalTab } from "./AdminExternal";
import { RolesTab, ApprovalRulesTab, CustomRolePicker } from "./AdminAccess";
import type { EditableStep } from "@/components/volt/ApprovalSteps";
import type { ExternalUser } from "@/lib/external";

type Hist = { version: number; action: string; at: string; by: string; note?: string; name?: string };
export type AdminData = {
  meId: string;
  workspaceName: string;
  settings: WorkspaceSettings;
  members: { userId: string; name: string; email: string; roles: Role[]; source: string; disabled: boolean; isGuest: boolean; lastLoginAt: string | null }[];
  groups: { id: string; entraGroupId: string; displayName: string; roles: Role[] }[];
  styleTemplates: { id: string; name: string; version: number; status: string; isDefault: boolean; updatedAt: string; styles: Styles; history: Hist[] }[];
  titleBlockLayouts: { id: string; name: string; version: number; status: string; isDefault: boolean; updatedAt: string; history: Hist[] }[];
  standardTitleBlocks: string[];
  projectTemplates: { id: string; name: string; description: string; version: number; status: string; isDefault: boolean; updatedAt: string; content: ProjectTemplateContent; seedPages: number; history: Hist[] }[];
  versions: { id: string; label: string }[];
  retention: { autosavesDue: number; projectsDue: number };
  entraEnabled: boolean;
  aiModel: string | null;
  external: ExternalUser[];
  customRoles: { id: string; name: string; description: string; audience: "INTERNAL" | "EXTERNAL"; actions: string[]; users: number }[];
  approvalRules: { steps: EditableStep[]; defaultReviewers: { id: string; name: string }[] };
  projects: { id: string; name: string; archived: boolean }[];
  mailConfigured: boolean;
};

const TABS = ["general", "members", "roles", "approvals", "external", "groups", "styles", "layouts", "templates", "retention"];

export function AdminView({ data, initialTab }: { data: AdminData; initialTab: string }) {
  const [tab, setTab] = React.useState(TABS.includes(initialTab) ? initialTab : "general");
  const change = (t: string) => {
    setTab(t);
    const u = new URL(location.href);
    u.searchParams.set("tab", t);
    window.history.replaceState(null, "", u);
  };
  return (
    <div>
      <PageHeader
        title="Administration"
        description={`Workspace “${data.workspaceName}” — policies, members, templates and retention.`}
        actions={
          <Button asChild>
            <Link href="/admin/audit">
              <ScrollText /> Audit log
            </Link>
          </Button>
        }
      />
      <TabsRoot value={tab} onValueChange={change}>
        <TabsList className="bg-panel px-6">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="members">Members</TabsTrigger>
          <TabsTrigger value="roles">Roles & permissions</TabsTrigger>
          <TabsTrigger value="approvals">Approval rules</TabsTrigger>
          <TabsTrigger value="external">External users</TabsTrigger>
          <TabsTrigger value="groups">Entra groups</TabsTrigger>
          <TabsTrigger value="styles">Style templates</TabsTrigger>
          <TabsTrigger value="layouts">Title block layouts</TabsTrigger>
          <TabsTrigger value="templates">Project templates</TabsTrigger>
          <TabsTrigger value="retention">Retention</TabsTrigger>
        </TabsList>
        <div className="p-6">
          <TabsContent value="general">
            <GeneralTab data={data} />
          </TabsContent>
          <TabsContent value="members">
            <MembersTab data={data} />
          </TabsContent>
          <TabsContent value="roles">
            <RolesTab data={data} />
          </TabsContent>
          <TabsContent value="approvals">
            <ApprovalRulesTab data={data} />
          </TabsContent>
          <TabsContent value="external">
            <ExternalTab data={data} />
          </TabsContent>
          <TabsContent value="groups">
            <GroupsTab data={data} />
          </TabsContent>
          <TabsContent value="styles">
            <StyleTemplatesTab data={data} />
          </TabsContent>
          <TabsContent value="layouts">
            <TitleBlockLayoutsTab data={data} />
          </TabsContent>
          <TabsContent value="templates">
            <ProjectTemplatesTab data={data} />
          </TabsContent>
          <TabsContent value="retention">
            <RetentionTab data={data} />
          </TabsContent>
        </div>
      </TabsRoot>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Row({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-2 border-b border-border px-4 py-3 last:border-0 sm:grid-cols-[1fr_260px] sm:items-center">
      <div>
        <p className="text-xs font-medium">{label}</p>
        {hint && <p className="text-2xs text-muted">{hint}</p>}
      </div>
      <div className="flex justify-start sm:justify-end">{children}</div>
    </div>
  );
}

function Num({ value, onChange, min = 0, max, id, label }: { value: number; onChange: (n: number) => void; min?: number; max?: number; id?: string; label: string }) {
  return <Input id={id} aria-label={label} type="number" min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} className="w-28 text-right tabular-nums" />;
}

function Optional({ value, onChange, label, unit, min = 1 }: { value: number | null; onChange: (v: number | null) => void; label: string; unit: string; min?: number }) {
  return (
    <div className="flex items-center gap-2">
      <Switch checked={value !== null} onCheckedChange={(c) => onChange(c ? value ?? 30 : null)} aria-label={`Enable ${label}`} />
      {value !== null ? (
        <>
          <Num value={value} onChange={(n) => onChange(n)} min={min} label={label} />
          <span className="text-2xs text-muted">{unit}</span>
        </>
      ) : (
        <span className="w-36 text-2xs text-muted">Off</span>
      )}
    </div>
  );
}

function pickBrandLogo(done: (logo: TitleBlockLogo) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg";
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const { readLogoFile } = await import("@/editor/ui/logoUpload");
      const { logo } = await readLogoFile(f);
      done({ type: logo.type, data: logo.data });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  input.click();
}

function GeneralTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const [s, setS] = React.useState<WorkspaceSettings>(data.settings);
  const [name, setName] = React.useState(data.workspaceName);
  const up = <K extends keyof WorkspaceSettings>(k: K, v: Partial<WorkspaceSettings[K]> | WorkspaceSettings[K]) =>
    setS((x) => ({ ...x, [k]: typeof v === "object" && v !== null && !Array.isArray(v) ? { ...(x[k] as object), ...(v as object) } : v }));
  const dirty = JSON.stringify(s) !== JSON.stringify(data.settings) || name !== data.workspaceName;
  const save = () => run(() => api("/api/admin/settings", { method: "PUT", json: { name, settings: s } }), "Workspace settings saved");
  const a = s.approval;
  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-16">
      <Section title="Workspace">
        <Row label="Workspace name">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="w-60" aria-label="Workspace name" />
        </Row>
      </Section>
      <Section title="Branding" description="Your organization, for the sign-in page, link previews, title blocks and cover sheets. Leave empty for an unbranded installation.">
        <Row label="Organization name">
          <Input value={s.branding.name} onChange={(e) => up("branding", { name: e.target.value })} className="w-72" maxLength={160} placeholder="e.g. Example Engineering Ltd" aria-label="Organization name" />
        </Row>
        <Row label="Address" hint="Manufacturer block of new cover sheets (with the name).">
          <Textarea value={s.branding.address} onChange={(e) => up("branding", { address: e.target.value })} className="w-72" rows={2} maxLength={600} aria-label="Organization address" />
        </Row>
        <Row label="Website">
          <Input value={s.branding.url} onChange={(e) => up("branding", { url: e.target.value })} className="w-72" maxLength={300} placeholder="https://" aria-label="Organization website" />
        </Row>
        <Row label="Logo" hint="Default company logo of title block logo cells and cover sheets that have none of their own. PNG, JPEG or SVG.">
          <span className="flex items-center gap-2">
            <span className="flex h-12 w-24 items-center justify-center overflow-hidden rounded border border-border bg-white">
              {s.branding.logo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoDataUrl(s.branding.logo)} alt="" className="max-h-full max-w-full object-contain" />
              ) : (
                <span className="text-2xs text-subtle">none</span>
              )}
            </span>
            <Button size="xs" variant="secondary" onClick={() => pickBrandLogo((logo) => up("branding", { logo }))}>
              Upload
            </Button>
            {s.branding.logo && (
              <Button size="xs" variant="ghost" onClick={() => up("branding", { logo: null })}>
                Remove
              </Button>
            )}
          </span>
        </Row>
      </Section>
      <Section title="Access & sessions">
        <Row label="New people from your domain" hint="Workspace role for someone who signs in with a company account for the first time (and no Entra group mapping applies). With “No access” they can sign in but see no projects until an admin gives them a role under Members.">
          <NativeSelect value={s.access.newMemberRole} onChange={(e) => up("access", { newMemberRole: e.target.value as WorkspaceSettings["access"]["newMemberRole"] })} className="w-60" aria-label="Role for new people">
            <option value="none">No access until an admin grants it</option>
            <option value="VIEWER">Viewer (sees every project)</option>
            <option value="DESIGNER">Designer (sees and edits every project)</option>
          </NativeSelect>
        </Row>
        <Row label="Deleting released projects" hint="Projects with released or signed versions are records. Off: people with “Delete projects” can only archive them. On: they can delete them permanently (the audit log keeps the deletion).">
          <Switch checked={s.access.deleteReleased} onCheckedChange={(c) => up("access", { deleteReleased: c })} aria-label="Allow deleting released projects" />
        </Row>
        <Row label="Guest accounts" hint="External (B2B guest) users signing in with Entra ID.">
          <NativeSelect value={s.guestPolicy} onChange={(e) => up("guestPolicy", e.target.value as WorkspaceSettings["guestPolicy"])} className="w-60" aria-label="Guest policy">
            <option value="deny">Deny sign-in</option>
            <option value="reviewOnly">Review only (invited projects)</option>
            <option value="allow">Allow with mapped roles</option>
          </NativeSelect>
        </Row>
        <Row label="Session length" hint="Hours before users must sign in again.">
          <Num value={s.sessionHours} onChange={(n) => up("sessionHours", n)} min={1} label="Session hours" />
        </Row>
        <Row label="Re-authentication for signing" hint="Signatories must have signed in within this many minutes.">
          <Num value={s.signReauthMinutes} onChange={(n) => up("signReauthMinutes", n)} min={1} label="Re-auth minutes" />
        </Row>
        <Row label="Link previews" hint="What a pasted project or library link shows in Teams, Slack or Outlook. Their servers fetch it without signing in, so anyone holding the link sees this.">
          <NativeSelect value={s.linkPreviews} onChange={(e) => up("linkPreviews", e.target.value as WorkspaceSettings["linkPreviews"])} className="w-60" aria-label="Link previews">
            <option value="picture">Name and picture (title page / symbol)</option>
            <option value="name">Name only</option>
            <option value="off">Nothing (just “Volt”)</option>
          </NativeSelect>
        </Row>
      </Section>
      <Section title="Approval policy" description="An approval is the approver’s electronic signature. When a version has its approvals and no open comments, Volt releases it and digitally signs the release PDF. Project templates can tighten these per project.">
        <Row label="Minimum approvals" hint="Distinct approvers needed to release a version — at least 2.">
          <Num value={Math.max(2, a.minApprovals)} onChange={(n) => up("approval", { minApprovals: Math.max(2, n) })} min={2} label="Minimum approvals" />
        </Row>
        <Row label="Sequential review by default" hint="Approvers decide one after another in the listed order.">
          <Switch checked={a.sequentialDefault} onCheckedChange={(c) => up("approval", { sequentialDefault: c })} aria-label="Sequential by default" />
        </Row>
        <Row label="Allow self-approval" hint="Authors and submitters may approve their own versions.">
          <Switch checked={a.allowSelfApproval} onCheckedChange={(c) => up("approval", { allowSelfApproval: c })} aria-label="Allow self-approval" />
        </Row>
        <Row label="Require all comments resolved" hint="Open comments block completion of a review.">
          <Switch checked={a.requireCommentsResolved} onCheckedChange={(c) => up("approval", { requireCommentsResolved: c })} aria-label="Require comments resolved" />
        </Row>
        <Row label="Approval expiry" hint="Approvals older than this must be given again (checked when the version is opened).">
          <Optional value={a.approvalExpiryDays} onChange={(v) => up("approval", { approvalExpiryDays: v })} label="approval expiry" unit="days" />
        </Row>
        <Row label="Changes to submitted versions" hint="Submitted versions are always frozen; changes go into a new version.">
          <NativeSelect value={a.editSubmitted} onChange={(e) => up("approval", { editSubmitted: e.target.value as "forbid" | "newVersion" })} className="w-60" aria-label="Edit submitted">
            <option value="newVersion">Offer “Start new version”</option>
            <option value="forbid">Forbid until review closes</option>
          </NativeSelect>
        </Row>
      </Section>
      <Section title="Signatures" description="Approvers sign their approval by typing their full name; Volt seals each approval (Ed25519 evidence record) and digitally signs the release PDF with the certificate below (see docs/SIGNING.md).">
        <div className="border-b border-border px-4 py-3">
          <Field label="Approval statement (shown to and recorded for every approver)">
            <Textarea rows={3} value={s.signature.statement} onChange={(e) => up("signature", { statement: e.target.value })} />
          </Field>
        </div>
        <PdfCertificate />
      </Section>
      <Section title="Exports">
        <Row label="Viewers can export">
          <Switch checked={s.exports.viewerCanExport} onCheckedChange={(c) => up("exports", { viewerCanExport: c })} aria-label="Viewers can export" />
        </Row>
        <Row label="Guests can export">
          <Switch checked={s.exports.guestCanExport} onCheckedChange={(c) => up("exports", { guestCanExport: c })} aria-label="Guests can export" />
        </Row>
        <Row label="Allowed formats">
          <div className="flex flex-wrap gap-3">
            {["pdf", "svg", "png", "qet", "dxf"].map((f) => (
              <label key={f} className="flex items-center gap-1.5 text-xs uppercase">
                <Checkbox checked={s.exports.formats.includes(f)} onCheckedChange={(c) => up("exports", { formats: c ? [...s.exports.formats, f] : s.exports.formats.filter((x) => x !== f) })} />
                {f}
              </label>
            ))}
          </div>
        </Row>
      </Section>
      <Section title="Notifications" description="In-app notifications are always on.">
        <Row label="Email notifications" hint="Requires SMTP_URL on the server.">
          <Switch checked={s.notifications.email} onCheckedChange={(c) => up("notifications", { email: c })} aria-label="Email notifications" />
        </Row>
        <Row label="Microsoft Teams webhook" hint="Incoming webhook URL for a channel (https).">
          <Input value={s.notifications.teamsWebhook ?? ""} onChange={(e) => up("notifications", { teamsWebhook: e.target.value || null })} placeholder="https://…" className="w-60" aria-label="Teams webhook URL" />
        </Row>
      </Section>
      <Section title="Retention">
        <Row label="Archive inactive projects" hint="Used by the retention cleanup.">
          <Optional value={s.retention.archiveAfterDays} onChange={(v) => up("retention", { archiveAfterDays: v })} label="archive after" unit="days" />
        </Row>
        <Row label="Delete autosaves after">
          <Num value={s.retention.deleteAutosavesAfterDays} onChange={(n) => up("retention", { deleteAutosavesAfterDays: n })} min={1} label="Delete autosaves after days" />
        </Row>
        <Row label="Keep audit log" hint="Years (informational; audit events are never deleted by Volt).">
          <Num value={s.retention.keepAuditYears} onChange={(n) => up("retention", { keepAuditYears: n })} min={1} label="Keep audit years" />
        </Row>
      </Section>
      <Section title="Collaboration" description="How people work together in the drawing editor.">
        <Row
          label="Live collaboration"
          hint="Several people edit the same version at once, see each other's cursors, selections and changes as they happen, and can follow or just watch. Off: one person edits a version at a time; conflicting saves are refused. Turning it off moves everyone currently editing to normal saving without losing changes."
        >
          <Switch checked={s.collaboration.live} onCheckedChange={(c) => up("collaboration", { live: c })} aria-label="Live collaboration" />
        </Row>
        <Row label="Show who is working now" hint="“Live now” avatars on project lists and project pages.">
          <Switch checked={s.collaboration.live && s.collaboration.presence} disabled={!s.collaboration.live} onCheckedChange={(c) => up("collaboration", { presence: c })} aria-label="Show who is working now" />
        </Row>
      </Section>
      <Section title="Release checklist" description="Checked when a version is submitted for review. A warning is shown to the designer and the approvers; a required point stops the submission until it is complete.">
        {RELEASE_CHECKS.map((c) => (
          <Row key={c.id} label={c.label} hint={c.hint}>
            <NativeSelect value={s.releaseChecks[c.id]} onChange={(e) => up("releaseChecks", { [c.id]: e.target.value as CheckMode })} className="w-32" aria-label={c.label}>
              <option value="off">Off</option>
              <option value="warn">Warning</option>
              <option value="block">Required</option>
            </NativeSelect>
          </Row>
        ))}
      </Section>
      <Section
        title="AI reviewer"
        description="A first review of every submitted version: electrical rule checks (connections, naming, short circuits, wrong wiring, safety, wire cross-sections) and an AI engineering review. Findings arrive as comments from “Volt AI Reviewer” that the designer resolves."
      >
        <Row label="AI reviewer" hint="Designers and reviewers can also run it from the editor's Review panel at any time.">
          <Switch checked={s.aiReview.enabled} onCheckedChange={(c) => up("aiReview", { enabled: c })} aria-label="AI reviewer" />
        </Row>
        <Row label="Run when a version is submitted for review">
          <Switch checked={s.aiReview.enabled && s.aiReview.onSubmit} disabled={!s.aiReview.enabled} onCheckedChange={(c) => up("aiReview", { onSubmit: c })} aria-label="Run on submit" />
        </Row>
        <Row
          label="AI engineering review"
          hint={
            data.aiModel
              ? `Sends the project's netlist (components, references, ratings, conductors) to ${data.aiModel} via the configured OpenAI endpoint. Off: rule checks only, nothing leaves the server.`
              : "Not available: set OPENAI_API_KEY on the server. Rule checks still run without it."
          }
        >
          <Switch checked={s.aiReview.enabled && s.aiReview.useModel && !!data.aiModel} disabled={!s.aiReview.enabled || !data.aiModel} onCheckedChange={(c) => up("aiReview", { useModel: c })} aria-label="AI engineering review" />
        </Row>
        <Row label="Rule-check findings posted as comments" hint="Lower levels appear only in the review summary.">
          <NativeSelect value={s.aiReview.minLevel} onChange={(e) => up("aiReview", { minLevel: e.target.value as WorkspaceSettings["aiReview"]["minLevel"] })} className="w-60" aria-label="Lowest level posted">
            <option value="error">Errors only</option>
            <option value="warning">Errors and warnings</option>
            <option value="info">Everything (including notes)</option>
          </NativeSelect>
        </Row>
        <div className="border-b border-border px-4 py-3 last:border-0">
          <p className="text-xs font-medium">House rules for the AI</p>
          <p className="mb-1.5 text-2xs text-muted">Your own design rules and conventions, e.g. “Control voltage is 24 V DC; every output card needs its own fuse; robot drives use 2.5 mm² minimum; wire numbers follow page.column”.</p>
          <Textarea rows={4} value={s.aiReview.instructions} onChange={(e) => up("aiReview", { instructions: e.target.value })} maxLength={8000} aria-label="House rules for the AI reviewer" />
        </div>
      </Section>
      <Section
        title="AI assistants (MCP)"
        description="Claude and other assistants that speak the Model Context Protocol connect to /api/mcp with a personal access token (each person creates theirs under Connect AI). They work as that person, with that person's roles and projects; everything they change is in the audit log as made via MCP."
      >
        <Row label="MCP server" hint="Off: every token is refused. Tokens are kept and work again when it is turned back on.">
          <Switch checked={s.mcp.enabled} onCheckedChange={(c) => up("mcp", { enabled: c })} aria-label="MCP server" />
        </Row>
        <Row label="Assistants may edit drawings" hint="Change references, component data, wires and numbering in working drafts (never submitted, approved, signed or released versions). Off: read, check and comment only.">
          <Switch checked={s.mcp.enabled && s.mcp.allowEdits} disabled={!s.mcp.enabled} onCheckedChange={(c) => up("mcp", { allowEdits: c })} aria-label="Assistants may edit drawings" />
        </Row>
        <Row label="Assistants may approve library components" hint="With the edit token of a library approver, an assistant may approve or send back components awaiting approval — recorded in that person's name. Off: assistants review and report, the approver decides in Library. Drawings are never approved, signed or released by assistants.">
          <Switch checked={s.mcp.enabled && s.mcp.allowEdits && s.mcp.allowLibraryApproval} disabled={!s.mcp.enabled || !s.mcp.allowEdits} onCheckedChange={(c) => up("mcp", { allowLibraryApproval: c })} aria-label="Assistants may approve library components" />
        </Row>
      </Section>
      <Section title="Editor & compatibility">
        <Row label=".qet format version" hint="Version written into exported .qet files.">
          <Input value={s.qetBaseline} onChange={(e) => up("qetBaseline", e.target.value)} className="w-28 text-right" aria-label="QET baseline" />
        </Row>
        <Row label="Autosave interval" hint="Seconds between editor autosaves.">
          <Num value={s.autosaveSeconds} onChange={(n) => up("autosaveSeconds", n)} min={1} label="Autosave seconds" />
        </Row>
        <Row label="Default version numbering" hint="Pre-selected for new projects.">
          <NativeSelect value={s.versionScheme} onChange={(e) => up("versionScheme", e.target.value as WorkspaceSettings["versionScheme"])} className="w-60" aria-label="Default version scheme">
            <option value="INTEGER">Integer (1, 2, 3)</option>
            <option value="DECIMAL">Decimal (0.1, 0.2)</option>
            <option value="LETTER">Letter (A, B, C)</option>
            <option value="CUSTOM">Custom pattern</option>
          </NativeSelect>
        </Row>
        <Row label="Library: approval required for organization elements">
          <Switch checked={s.library.requireApprovalForOrg} onCheckedChange={(c) => up("library", { requireApprovalForOrg: c })} aria-label="Library approval required" />
        </Row>
      </Section>
      <div className="sticky bottom-3 z-10 flex justify-end gap-2 rounded-lg border border-border bg-panel/95 px-4 py-2.5 shadow-float backdrop-blur">
        {dirty && <span className="mr-auto self-center text-2xs text-warning">Unsaved changes</span>}
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => (setS(data.settings), setName(data.workspaceName))}>
          Discard
        </Button>
        <Button variant="primary" onClick={save} disabled={!dirty || busy}>
          {busy ? <Spinner /> : <Save />} Save settings
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

type PdfCertInfo = { subject: string; issuer: string; fingerprint: string; notBefore: string; notAfter: string; selfSigned: boolean; source: "environment" | "uploaded" | "generated" };

/** The certificate that digitally signs release PDFs: see it, hand it to IT, replace it with a CA-issued one. */
function PdfCertificate() {
  const [info, setInfo] = React.useState<PdfCertInfo | null>(null);
  const [env, setEnv] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    api<{ certificate: PdfCertInfo; fromEnvironment: boolean }>("/api/admin/pdf-certificate")
      .then((j) => {
        setInfo(j.certificate);
        setEnv(j.fromEnvironment);
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("password", password);
      const r = await fetch("/api/admin/pdf-certificate", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Upload failed");
      setInfo(j.certificate);
      setOpen(false);
      setFile(null);
      setPassword("");
      toast.success("Certificate replaced — new releases are signed with it");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="px-4 py-3">
      <p className="text-xs font-medium">Release PDF certificate</p>
      <p className="mt-0.5 text-2xs text-muted">Every released version’s PDF is digitally signed with this certificate. PDF readers show any later change to the file.</p>
      {!info ? (
        <div className="py-2 text-subtle">
          <Spinner />
        </div>
      ) : (
        <dl className="mt-2 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-2xs">
          <dt className="text-muted">Signed by</dt>
          <dd className="break-words">{info.subject}</dd>
          <dt className="text-muted">Issued by</dt>
          <dd className="break-words">
            {info.selfSigned ? "Self-signed (generated by Volt)" : info.issuer}
            {info.source === "uploaded" && " · uploaded"}
            {info.source === "environment" && " · from PDF_SIGNING_P12"}
          </dd>
          <dt className="text-muted">Valid until</dt>
          <dd>{new Date(info.notAfter).toLocaleDateString(undefined, { dateStyle: "medium" })}</dd>
          <dt className="text-muted">SHA-256</dt>
          <dd className="break-all font-mono text-[10px]">{info.fingerprint}</dd>
        </dl>
      )}
      {info?.selfSigned && (
        <p className="mt-2 rounded-md bg-warning-soft px-2 py-1.5 text-2xs text-warning">
          PDF readers show these files as signed and unchanged, but the signer as not yet trusted. Give IT the certificate to trust (Acrobat: Preferences → Signatures → Identities &amp; Trusted Certificates), or upload one issued by a trusted CA.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="xs" variant="secondary" asChild>
          <a href="/api/admin/pdf-certificate?download=cer">Download certificate (.cer)</a>
        </Button>
        {!env && (
          <Button size="xs" variant="ghost" onClick={() => setOpen((x) => !x)} aria-expanded={open}>
            Upload a CA-issued certificate…
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-2 grid gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
          <Field label="Certificate with private key (.p12 / .pfx, RSA)">
            <Input type="file" accept=".p12,.pfx,application/x-pkcs12" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <Field label="Password">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
          </Field>
          <Button size="sm" variant="primary" disabled={!file || busy} onClick={upload}>
            {busy ? <Spinner /> : <Save />} Use this certificate
          </Button>
        </div>
      )}
    </div>
  );
}

function RoleChecks({ roles, onChange, disabled, who }: { roles: Role[]; onChange: (r: Role[]) => void; disabled?: boolean; who: string }) {
  return (
    <>
      {ROLES.map((r) => (
        <td key={r} className="text-center">
          <Checkbox className="mx-auto" checked={roles.includes(r)} disabled={disabled} aria-label={`${ROLE_LABEL[r]} for ${who}`} onCheckedChange={(c) => onChange(c ? [...roles, r] : roles.filter((x) => x !== r))} />
        </td>
      ))}
    </>
  );
}

function RoleHead() {
  return (
    <>
      {ROLES.map((r) => (
        <th key={r} className="w-16 text-center" title={`${ROLE_LABEL[r]}: ${ROLE_DESCRIPTION[r]}`}>
          {r.charAt(0) + r.slice(1).toLowerCase()}
        </th>
      ))}
    </>
  );
}

function MembersTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const [adding, setAdding] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [toggle, setToggle] = React.useState<AdminData["members"][number] | null>(null);
  const [revoke, setRevoke] = React.useState(false);
  const list = data.members.filter((m) => !q || `${m.name} ${m.email}`.toLowerCase().includes(q.toLowerCase()));
  const viewerOnly = data.members.filter((m) => m.source !== "GROUP" && m.roles.length === 1 && m.roles[0] === "VIEWER").length;
  return (
    <Section
      title="Members"
      description="A role applies to every project the person can see — all workspace projects, plus restricted ones that list them. People without a role can sign in but see nothing. See Roles & permissions for exactly what each role allows. Group memberships come from Entra group mappings and are recomputed at sign-in; editing roles here makes them manual."
      actions={
        <>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" className="w-44" aria-label="Filter members" />
          {viewerOnly > 0 && (
            <Button size="xs" variant="danger-ghost" onClick={() => setRevoke(true)}>
              <UserX /> Remove Viewer access ({viewerOnly})
            </Button>
          )}
          <Button size="xs" variant="primary" onClick={() => setAdding(true)}>
            <UserPlus /> Add member
          </Button>
        </>
      }
    >
      <div className="overflow-x-auto">
        <Table>
          <thead>
            <tr>
              <th>User</th>
              <th className="w-20">Source</th>
              <RoleHead />
              {data.customRoles.some((r) => r.audience === "INTERNAL") && <th className="w-40">Custom roles</th>}
              <th className="w-24">Last sign-in</th>
              <th className="w-24" />
            </tr>
          </thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.userId} className={m.disabled ? "opacity-60" : ""}>
                <td>
                  <span className="flex items-center gap-2">
                    <Avatar name={m.name} size={20} />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium">
                        {m.name} {m.userId === data.meId && <Badge>You</Badge>} {!m.roles.length && !m.disabled && <Badge tone="warning">No access</Badge>} {m.isGuest && <Badge tone="warning">Guest</Badge>} {m.disabled && <Badge tone="danger">Disabled</Badge>}
                      </span>
                      <span className="block truncate text-2xs text-muted">{m.email}</span>
                    </span>
                  </span>
                </td>
                <td>
                  <Badge tone={m.source === "GROUP" ? "accent" : "neutral"}>{m.source === "GROUP" ? "Group" : m.source === "DOMAIN" ? "Sign-in" : "Manual"}</Badge>
                </td>
                <RoleChecks roles={m.roles} who={m.name} disabled={busy} onChange={(roles) => run(() => api(`/api/admin/members/${m.userId}`, { method: "PATCH", json: { roles } }), roles.length ? "Roles updated" : `${m.name} has no access now`)} />
                {data.customRoles.some((r) => r.audience === "INTERNAL") && (
                  <td>
                    <CustomRolePicker roles={m.roles} options={data.customRoles.filter((r) => r.audience === "INTERNAL")} who={m.name} disabled={busy} onChange={(roles) => run(() => api(`/api/admin/members/${m.userId}`, { method: "PATCH", json: { roles } }), roles.length ? "Roles updated" : `${m.name} has no access now`)} />
                  </td>
                )}
                <td className="text-2xs text-muted">{m.lastLoginAt ? relTime(m.lastLoginAt) : "Never"}</td>
                <td className="text-right">
                  {m.userId !== data.meId && (
                    <Button size="xs" variant={m.disabled ? "secondary" : "danger-ghost"} onClick={() => setToggle(m)}>
                      {m.disabled ? <UserCheck /> : <UserX />} {m.disabled ? "Enable" : "Disable"}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {adding && <AddWorkspaceMember onClose={() => setAdding(false)} />}
      {revoke && (
        <PromptDialog
          open
          danger
          onOpenChange={(o) => !o && setRevoke(false)}
          title={`Remove Viewer access from ${viewerOnly} ${viewerOnly === 1 ? "person" : "people"}?`}
          description="Everyone whose only workspace role is Viewer (typically people added automatically when they first signed in) stops seeing all projects. They can still sign in and keep the projects they were added to. Group-mapped members are not changed."
          confirmLabel="Remove access"
          onConfirm={async () => {
            if (await run(() => api("/api/admin/members/revoke-viewers", { method: "POST" }), "Viewer access removed")) setRevoke(false);
          }}
        />
      )}
      {toggle && (
        <PromptDialog
          open
          danger={!toggle.disabled}
          onOpenChange={(o) => !o && setToggle(null)}
          title={toggle.disabled ? `Enable ${toggle.name}?` : `Disable ${toggle.name}?`}
          description={toggle.disabled ? "They can sign in again with their existing roles." : "They can no longer sign in or use the API. Their history (versions, reviews, signatures, audit) is kept."}
          confirmLabel={toggle.disabled ? "Enable" : "Disable user"}
          onConfirm={async () => {
            if (await run(() => api(`/api/admin/members/${toggle.userId}`, { method: "PATCH", json: { disabled: !toggle.disabled } }), toggle.disabled ? "User enabled" : "User disabled")) setToggle(null);
          }}
        />
      )}
    </Section>
  );
}

function AddWorkspaceMember({ onClose }: { onClose: () => void }) {
  const [run, busy] = useMutation();
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [roles, setRoles] = React.useState<Role[]>(["DESIGNER"]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add member" description="Pre-creates the account. The person signs in with this email address (Microsoft Entra ID).">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run(() => api("/api/admin/members", { method: "POST", json: { email, name: name || undefined, roles } }), `Added ${email}`)) onClose();
          }}
        >
          <Field label="Email *">
            <Input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />
          </Field>
          <Field label="Display name" hint="Updated from Entra ID at first sign-in.">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <fieldset>
            <legend className="mb-1 text-2xs font-medium text-muted">Roles</legend>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {ROLES.map((r) => (
                <label key={r} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                  <Checkbox className="mt-0.5" checked={roles.includes(r)} onCheckedChange={(c) => setRoles((x) => (c ? [...x, r] : x.filter((y) => y !== r)))} />
                  <span>
                    <span className="block text-xs font-medium">{ROLE_LABEL[r]}</span>
                    <span className="block text-2xs text-muted">{ROLE_DESCRIPTION[r]}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !roles.length}>
              {busy && <Spinner />} Add member
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GroupsTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const [f, setF] = React.useState({ entraGroupId: "", displayName: "", roles: ["VIEWER"] as Role[] });
  const [del, setDel] = React.useState<AdminData["groups"][number] | null>(null);
  return (
    <div className="space-y-4">
      <Section title="Entra ID group mappings" description={`Members of a mapped group receive its roles at sign-in (the app registration must emit the “groups” claim).${data.entraEnabled ? "" : " Entra ID is not configured on this server yet."}`}>
        {data.groups.length === 0 ? (
          <Empty icon={<Users />} title="No group mappings">Map an Entra security group (object id) to Volt roles below — e.g. “Electrical Engineering” → Designer.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <th>Group</th>
                  <RoleHead />
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {data.groups.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <p className="text-xs font-medium">{g.displayName}</p>
                      <p className="font-mono text-2xs text-muted">{g.entraGroupId}</p>
                    </td>
                    <RoleChecks roles={g.roles} who={g.displayName} disabled={busy} onChange={(roles) => (roles.length ? run(() => api(`/api/admin/groups/${g.id}`, { method: "PATCH", json: { roles } }), "Mapping updated") : undefined)} />
                    <td>
                      <Button size="icon-sm" variant="danger-ghost" aria-label={`Remove mapping ${g.displayName}`} onClick={() => setDel(g)}>
                        <Trash2 />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Section>
      <Section title="Add mapping">
        <form
          className="grid gap-3 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run(() => api("/api/admin/groups", { method: "POST", json: f }), "Group mapped")) setF({ entraGroupId: "", displayName: "", roles: ["VIEWER"] });
          }}
        >
          <Field label="Group object id">
            <Input required value={f.entraGroupId} onChange={(e) => setF({ ...f, entraGroupId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" className="font-mono" />
          </Field>
          <Field label="Display name">
            <Input required value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} placeholder="Electrical Engineering" />
          </Field>
          <Button type="submit" variant="primary" disabled={busy || !f.roles.length}>
            <Plus /> Add
          </Button>
          <div className="flex flex-wrap gap-3 sm:col-span-3">
            {ROLES.map((r) => (
              <label key={r} className="flex items-center gap-1.5 text-xs">
                <Checkbox checked={f.roles.includes(r)} onCheckedChange={(c) => setF({ ...f, roles: c ? [...f.roles, r] : f.roles.filter((x) => x !== r) })} />
                {ROLE_LABEL[r]}
              </label>
            ))}
          </div>
        </form>
      </Section>
      {del && (
        <PromptDialog
          open
          danger
          onOpenChange={(o) => !o && setDel(null)}
          title={`Remove mapping “${del.displayName}”?`}
          description="Members lose these roles at their next sign-in (unless they also have manual roles)."
          confirmLabel="Remove"
          onConfirm={async () => {
            if (await run(() => api(`/api/admin/groups/${del.id}`, { method: "DELETE" }), "Mapping removed")) setDel(null);
          }}
        />
      )}
    </div>
  );
}

function RetentionTab({ data }: { data: AdminData }) {
  const [run, busy] = useMutation();
  const [confirm, setConfirm] = React.useState(false);
  const r = data.settings.retention;
  return (
    <div className="max-w-2xl space-y-4">
      <BackupSection />
      <Section title="Retention cleanup" description="Uses the retention settings from the General tab. Every run is recorded in the audit log.">
        <dl className="grid grid-cols-[1fr_auto] gap-y-2 p-4 text-xs">
          <dt>Delete editor autosaves older than {r.deleteAutosavesAfterDays} days</dt>
          <dd className="text-right font-medium tabular-nums">{data.retention.autosavesDue} due</dd>
          <dt>{r.archiveAfterDays ? `Archive projects inactive for ${r.archiveAfterDays} days` : "Archiving inactive projects is off"}</dt>
          <dd className="text-right font-medium tabular-nums">{r.archiveAfterDays ? `${data.retention.projectsDue} due` : "—"}</dd>
          <dt className="text-muted">Versions, reviews, signatures and audit events are never deleted by retention.</dt>
          <dd />
        </dl>
        <div className="flex justify-end border-t border-border px-4 py-3">
          <Button variant="primary" onClick={() => setConfirm(true)} disabled={busy}>
            <Eraser /> Run cleanup now
          </Button>
        </div>
      </Section>
      <PromptDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Run retention cleanup?"
        description={`Deletes ${data.retention.autosavesDue} autosave${data.retention.autosavesDue === 1 ? "" : "s"}${r.archiveAfterDays ? ` and archives ${data.retention.projectsDue} project${data.retention.projectsDue === 1 ? "" : "s"}` : ""}.`}
        confirmLabel="Run now"
        onConfirm={async () => {
          const res = await run(() => api<{ autosaves: number; projects: number }>("/api/admin/retention", { method: "POST", json: {} }), (j) => `Deleted ${j.autosaves} autosaves, archived ${j.projects} projects`);
          if (res) setConfirm(false);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */

type BackupStatus = {
  config: { enabled: boolean; bucket: string | null; prefix: string; region: string; intervalHours: number; keepDays: number; encryption: string; includeSigningKey: boolean };
  lastOk: { at: string; key: string | null; bytes: number | null } | null;
  running: boolean;
  runs: { id: string; trigger: string; status: string; startedAt: string; finishedAt: string | null; key: string | null; bytes: number | null; sha256: string | null; error: string | null }[];
};

const mb = (b: number | null) => (b == null ? "—" : `${(b / 1048576).toFixed(1)} MB`);

/** Database backups to S3: where they go, how often, the recent runs, and "Back up now". */
function BackupSection() {
  const [st, setSt] = React.useState<BackupStatus | null>(null);
  const [run, busy] = useMutation();
  const load = React.useCallback(() => void api<BackupStatus>("/api/admin/backups").then(setSt).catch(() => {}), []);
  React.useEffect(load, [load]);
  if (!st) return null;
  const c = st.config;
  const stale = c.enabled && (!st.lastOk || Date.now() - new Date(st.lastOk.at).getTime() > c.intervalHours * 2 * 3600_000);
  return (
    <Section
      title="Database backups"
      description="Projects, drawings, library, comments, signatures and files all live in one database; it is copied to S3 on a schedule."
      actions={
        c.enabled ? (
          <Button
            size="xs"
            variant="primary"
            disabled={busy || st.running}
            onClick={async () => {
              await run(() => api("/api/admin/backups", { method: "POST", json: {} }), "Backup uploaded", { refresh: false });
              load();
            }}
          >
            {busy || st.running ? <Spinner /> : <Save />} Back up now
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3 p-4 text-xs">
        {!c.enabled ? (
          <p className="rounded-md border border-warning/30 bg-warning-soft p-2.5">
            Backups are <b>off</b>. Set <code>BACKUP_S3_BUCKET</code> (and AWS credentials or an instance role) in the server’s <code>.env</code> and restart Volt.
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-[140px_1fr] gap-y-1.5">
              <dt className="text-muted">Destination</dt>
              <dd className="font-mono text-2xs">
                s3://{c.bucket}/{c.prefix} <span className="text-muted">({c.region}, {c.encryption})</span>
              </dd>
              <dt className="text-muted">Schedule</dt>
              <dd>
                Every {c.intervalHours} h, kept {c.keepDays} day{c.keepDays === 1 ? "" : "s"} (the newest 7 always)
              </dd>
              <dt className="text-muted">Last backup</dt>
              <dd className={stale ? "font-medium text-danger" : ""}>{st.lastOk ? `${relTime(st.lastOk.at)} · ${mb(st.lastOk.bytes)}` : "none yet"}</dd>
            </dl>
            {st.runs.length > 0 && (
              <Table>
                <thead>
                  <tr>
                    <th>Started</th>
                    <th>Trigger</th>
                    <th>Status</th>
                    <th className="text-right">Size</th>
                  </tr>
                </thead>
                <tbody>
                  {st.runs.slice(0, 8).map((r) => (
                    <tr key={r.id} title={r.error ?? r.key ?? ""}>
                      <td>{relTime(r.startedAt)}</td>
                      <td className="capitalize">{r.trigger.toLowerCase()}</td>
                      <td>
                        <Badge tone={r.status === "OK" ? "success" : r.status === "FAILED" ? "danger" : "neutral"}>{r.status === "OK" ? "Uploaded" : r.status === "FAILED" ? "Failed" : "Running"}</Badge>
                        {r.error && <span className="ml-2 text-2xs text-danger">{r.error.slice(0, 80)}</span>}
                      </td>
                      <td className="text-right tabular-nums">{mb(r.bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </>
        )}
      </div>
    </Section>
  );
}
