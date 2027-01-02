import type { TitleBlockLogo } from "@/core/model";
import { DEFAULT_RELEASE_CHECKS, parseReleaseChecks, type ReleaseChecks } from "@/core/release-checks";

/** every release needs at least this many approvals, from different people (an approval is that person's signature) */
export const MIN_APPROVALS = 2;

export type ApprovalPolicy = {
  /** never below MIN_APPROVALS */
  minApprovals: number;
  sequentialDefault: boolean;
  allowSelfApproval: boolean;
  requireCommentsResolved: boolean;
  approvalExpiryDays: number | null;
  /** @deprecated approvals are the signatures and the last approval releases the version; kept for stored settings */
  signatureRequiredForRelease: boolean;
  /** @deprecated see signatureRequiredForRelease */
  requiredSignatories: number;
  editSubmitted: "forbid" | "newVersion";
};

/**
 * A mandatory approval step: added by the server to every review it applies to, and the review
 * cannot complete until one of its people has approved. The submitter can neither remove nor skip it.
 * Several people make the step robust to absence (any one of them approves); an author or submitter
 * never approves their own work when self-approval is off, so another person of the step must.
 */
export type ApprovalStep = { id: string; name: string; userIds: string[] };

export type WorkspaceSettings = {
  guestPolicy: "deny" | "reviewOnly" | "allow";
  sessionHours: number;
  signReauthMinutes: number;
  approval: ApprovalPolicy;
  signature: { provider: "builtin"; statement: string; expiryDays: number };
  exports: { viewerCanExport: boolean; guestCanExport: boolean; formats: string[] };
  retention: { archiveAfterDays: number | null; deleteAutosavesAfterDays: number; keepAuditYears: number };
  notifications: { email: boolean; teamsWebhook: string | null };
  qetBaseline: string;
  autosaveSeconds: number;
  library: { requireApprovalForOrg: boolean };
  versionScheme: "INTEGER" | "DECIMAL" | "LETTER" | "CUSTOM";
  /**
   * What a shared link shows in Teams, Slack, Outlook … (their servers fetch it without signing in):
   * "off" — only "Volt"; "name" — project / component name; "picture" — name and a picture of the
   * title page or symbol.
   */
  linkPreviews: "off" | "name" | "picture";
  /**
   * Live collaboration. live: several people edit the same version at once and see each other's
   * cursors, selections and changes (off: one editor at a time, saves are checked for conflicts).
   * presence: project lists and pages show who is working in a project right now.
   */
  collaboration: { live: boolean; presence: boolean };
  /**
   * Who sees what. newMemberRole: workspace role for people who sign in from an allowed email
   * domain without an Entra group mapping ("none": they can sign in but have no project capability
   * until an admin assigns a role). projectSharing: who may add or remove project members
   * ("admins": workspace admins only; "owners": project owners too).
   * projectSharing is no longer read: restricting a project is the "project.share" permission.
   * deleteReleased: projects with released or signed versions may be deleted (by people with
   * "project.delete"); off: they can only be archived, so the release record is kept.
   */
  access: { newMemberRole: "none" | "VIEWER" | "DESIGNER"; projectSharing: "admins" | "owners"; deleteReleased: boolean };
  /**
   * Approval rules that cannot be bypassed. steps: mandatory approval steps on every review in the
   * workspace (projects may add their own, never remove these). defaultReviewers: pre-filled in the
   * submit dialog (the submitter may remove them).
   */
  approvalRules: { steps: ApprovalStep[]; defaultReviewers: string[] };
  /**
   * Your organization: shown on the sign-in page and link previews, used as the default company
   * logo of title blocks and cover sheets, and as the manufacturer of new cover sheets.
   */
  branding: { name: string; address: string; url: string; logo: TitleBlockLogo | null };
  /**
   * Automated first review when a version is submitted (and on demand): electrical rule checks
   * (connections, naming, short circuits, wiring, safety, cross-sections) and — with useModel and
   * OPENAI_API_KEY set — an AI engineering review of the netlist. Findings become review comments
   * by "Volt AI Reviewer" that the designer resolves. minLevel: lowest rule-check level posted as a
   * comment (lower ones are only summarised). instructions: house rules added to the AI prompt.
   */
  aiReview: { enabled: boolean; onSubmit: boolean; useModel: boolean; minLevel: "error" | "warning" | "info"; instructions: string };
  /** what a version should have before it is submitted: off, a warning, or it cannot be submitted (core/release-checks) */
  releaseChecks: ReleaseChecks;
  /**
   * MCP server (/api/mcp): AI assistants (Claude and other MCP clients) connect with a personal
   * access token and work as that person. enabled: tokens work at all; allowEdits: tokens may
   * change working drafts (otherwise read, check and comment only). allowLibraryApproval: an edit
   * token of a library approver may approve / reject components awaiting approval (otherwise
   * assistants only review and report; the approver decides in Library).
   */
  mcp: { enabled: boolean; allowEdits: boolean; allowLibraryApproval: boolean };
};

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  guestPolicy: "reviewOnly",
  sessionHours: 12,
  signReauthMinutes: 10,
  approval: {
    minApprovals: MIN_APPROVALS,
    sequentialDefault: false,
    allowSelfApproval: false,
    requireCommentsResolved: true,
    approvalExpiryDays: null,
    signatureRequiredForRelease: false,
    requiredSignatories: 0,
    editSubmitted: "newVersion",
  },
  signature: {
    provider: "builtin",
    statement: "I have reviewed this drawing version and approve it for release. I understand this electronic signature is attributable to me.",
    expiryDays: 14,
  },
  exports: { viewerCanExport: true, guestCanExport: false, formats: ["pdf", "svg", "png", "qet", "dxf"] },
  retention: { archiveAfterDays: null, deleteAutosavesAfterDays: 30, keepAuditYears: 10 },
  notifications: { email: false, teamsWebhook: null },
  qetBaseline: "0.100",
  autosaveSeconds: 4,
  library: { requireApprovalForOrg: true },
  versionScheme: "INTEGER",
  linkPreviews: "picture",
  collaboration: { live: true, presence: true },
  access: { newMemberRole: "none", projectSharing: "admins", deleteReleased: false },
  approvalRules: { steps: [], defaultReviewers: [] },
  branding: { name: "", address: "", url: "", logo: null },
  aiReview: { enabled: true, onSubmit: true, useModel: true, minLevel: "warning", instructions: "" },
  releaseChecks: DEFAULT_RELEASE_CHECKS,
  mcp: { enabled: true, allowEdits: true, allowLibraryApproval: true },
};

export function parseSettings(s: string | null | undefined): WorkspaceSettings {
  let v: Partial<WorkspaceSettings> = {};
  try {
    v = JSON.parse(s || "{}");
  } catch {}
  return {
    ...DEFAULT_SETTINGS,
    ...v,
    approval: withApprovalFloor({ ...DEFAULT_SETTINGS.approval, ...(v.approval ?? {}) }),
    signature: { ...DEFAULT_SETTINGS.signature, ...(v.signature ?? {}) },
    exports: { ...DEFAULT_SETTINGS.exports, ...(v.exports ?? {}) },
    retention: { ...DEFAULT_SETTINGS.retention, ...(v.retention ?? {}) },
    notifications: { ...DEFAULT_SETTINGS.notifications, ...(v.notifications ?? {}) },
    library: { ...DEFAULT_SETTINGS.library, ...(v.library ?? {}) },
    collaboration: { ...DEFAULT_SETTINGS.collaboration, ...(v.collaboration ?? {}) },
    access: { ...DEFAULT_SETTINGS.access, ...(v.access ?? {}) },
    approvalRules: parseApprovalRules(v.approvalRules),
    branding: { ...DEFAULT_SETTINGS.branding, ...(v.branding ?? {}) },
    aiReview: { ...DEFAULT_SETTINGS.aiReview, ...(v.aiReview ?? {}) },
    releaseChecks: parseReleaseChecks(v.releaseChecks),
    mcp: { ...DEFAULT_SETTINGS.mcp, ...(v.mcp ?? {}) },
  };
}

/** the approval rules that always hold: at least MIN_APPROVALS approvals, no separate signing step */
export function withApprovalFloor(p: ApprovalPolicy): ApprovalPolicy {
  return { ...p, minApprovals: Math.max(MIN_APPROVALS, Number(p.minApprovals) || 0), signatureRequiredForRelease: false, requiredSignatories: 0 };
}

const cleanSteps = (x: unknown): ApprovalStep[] =>
  (Array.isArray(x) ? x : [])
    .filter((s): s is ApprovalStep => !!s && typeof s === "object" && typeof (s as ApprovalStep).id === "string" && typeof (s as ApprovalStep).name === "string" && Array.isArray((s as ApprovalStep).userIds))
    .map((s) => ({ id: s.id, name: s.name, userIds: s.userIds.filter((u) => typeof u === "string") }));

export function parseApprovalRules(v: unknown): WorkspaceSettings["approvalRules"] {
  const o = (v && typeof v === "object" ? v : {}) as Partial<WorkspaceSettings["approvalRules"]>;
  return { steps: cleanSteps(o.steps), defaultReviewers: Array.isArray(o.defaultReviewers) ? o.defaultReviewers.filter((u) => typeof u === "string") : [] };
}

/** a project's own required steps (Project.approvalSteps JSON) */
export function parseProjectSteps(s: string | null | undefined): ApprovalStep[] {
  try {
    return cleanSteps(JSON.parse(s || "[]"));
  } catch {
    return [];
  }
}
