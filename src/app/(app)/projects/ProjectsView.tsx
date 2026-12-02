"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { Star, Plus, Folder, FolderOpen, FolderPlus, MoreHorizontal, Clock, Layers, Archive, Search, Pencil, Trash2, Tag, X, FolderKanban, Lock, PenLine, ArrowUp, ArrowDown, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Empty, Tip } from "@/components/ui/misc";
import { StatusBadge } from "@/components/ui/status";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { api } from "@/lib/fetcher";
import { cn, relTime } from "@/lib/utils";
import { PromptDialog, useMutation } from "@/components/volt/common";
import { NewProjectDialog } from "./NewProjectDialog";
import { ImportQetButton } from "./ImportQet";
import { LiveStack, useLivePeople } from "@/components/live/LiveNow";

export type ProjectRow = {
  id: string;
  name: string;
  number: string | null;
  description: string;
  tags: string[];
  folderId: string | null;
  favorite: boolean;
  updatedAt: string;
  versionCount: number;
  latest: { id: string; label: string; status: string } | null;
  released: { label: string } | null;
  openVersionId: string | null;
  /** only the people on its access list (and admins) see it */
  restricted: boolean;
  createdBy: string;
};
export type FolderRow = { id: string; name: string; parentId: string | null; count: number };
export type TemplateOption = { id: string; name: string; description: string; isDefault: boolean; requiredFields: string[]; styleTemplateId?: string | null; titleBlockLayoutId?: string | null };
type Stage = "draft" | "review" | "released";
type Filters = { folder: string | null; tag: string | null; state: "ACTIVE" | "ARCHIVED"; q: string; view: "all" | "favorites" | "recent"; status: Stage | null };

export function ProjectsView(p: {
  projects: ProjectRow[];
  folders: FolderRow[];
  tags: string[];
  totals: { all: number; favorites: number };
  filters: Filters;
  stageCounts: Record<Stage, number>;
  canCreate: boolean;
  templates: TemplateOption[];
  defaultScheme: string;
}) {
  const router = useRouter();
  const path = usePathname();
  const [newOpen, setNewOpen] = React.useState(false);
  const [q, setQ] = React.useState(p.filters.q);
  const href = React.useCallback(
    (patch: Partial<Filters>) => {
      const f = { ...p.filters, ...patch };
      const sp = new URLSearchParams();
      if (f.folder) sp.set("folder", f.folder);
      if (f.tag) sp.set("tag", f.tag);
      if (f.state !== "ACTIVE") sp.set("state", f.state);
      if (f.q) sp.set("q", f.q);
      if (f.view !== "all") sp.set("view", f.view);
      if (f.status) sp.set("status", f.status);
      const s = sp.toString();
      return s ? `${path}?${s}` : path;
    },
    [p.filters, path],
  );
  React.useEffect(() => {
    if (q === p.filters.q) return;
    const t = setTimeout(() => router.replace(href({ q })), 250);
    return () => clearTimeout(t);
  }, [q, p.filters.q, href, router]);

  const folderName = p.filters.folder ? p.folders.find((f) => f.id === p.filters.folder)?.name : null;
  const heading = p.filters.view === "favorites" ? "Favorites" : p.filters.view === "recent" ? "Recent" : folderName ?? "All projects";
  const filtered = !!(p.filters.folder || p.filters.tag || p.filters.q || p.filters.view !== "all" || p.filters.status);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Projects"
        description="Electrical drawings with versioning, review and release control."
        actions={
          p.canCreate && (
            <>
              <ImportQetButton folders={p.folders} currentFolder={p.filters.folder} />
              <Button variant="primary" onClick={() => setNewOpen(true)}>
                <Plus /> New project
              </Button>
            </>
          )
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-56 shrink-0 overflow-y-auto border-r border-border bg-panel p-2 md:block" aria-label="Project folders">
          <nav className="space-y-0.5">
            <SideLink href={href({ folder: null, view: "all", tag: null })} active={!p.filters.folder && p.filters.view === "all"} icon={<Layers />} label="All projects" count={p.totals.all} />
            <SideLink href={href({ folder: null, view: "favorites", tag: null })} active={p.filters.view === "favorites"} icon={<Star />} label="Favorites" count={p.totals.favorites} />
            <SideLink href={href({ folder: null, view: "recent", tag: null })} active={p.filters.view === "recent"} icon={<Clock />} label="Recent" />
          </nav>
          <FolderTree folders={p.folders} active={p.filters.folder} href={(id) => href({ folder: id, view: "all" })} canEdit={p.canCreate} />
          {p.tags.length > 0 && (
            <div className="mt-4">
              <p className="px-2 pb-1 text-2xs font-semibold uppercase tracking-wide text-muted">Tags</p>
              <div className="flex flex-wrap gap-1 px-2">
                {p.tags.map((t) => (
                  <Link
                    key={t}
                    href={href({ tag: p.filters.tag === t ? null : t })}
                    className={cn("inline-flex h-5 items-center rounded-full border px-2 text-2xs", p.filters.tag === t ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:bg-hover hover:text-fg")}
                    aria-pressed={p.filters.tag === t}
                  >
                    {t}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </aside>
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-6 py-2.5">
            <h2 className="mr-2 text-sm font-semibold">{heading}</h2>
            <div className="flex items-center gap-1" role="group" aria-label="Filter by stage">
              {STAGES.map((st) => (
                <Link
                  key={st.id}
                  href={href({ status: p.filters.status === st.id ? null : st.id })}
                  aria-pressed={p.filters.status === st.id}
                  className={cn(
                    "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-2xs font-medium",
                    p.filters.status === st.id ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  <span className={cn("size-1.5 rounded-full", st.dot)} /> {st.label}
                  <span className="tabular-nums text-subtle">{p.stageCounts[st.id]}</span>
                </Link>
              ))}
            </div>
            {p.filters.tag && (
              <Link href={href({ tag: null })} className="inline-flex h-5 items-center gap-1 rounded-full border border-accent bg-accent-soft px-2 text-2xs text-accent" aria-label={`Remove tag filter ${p.filters.tag}`}>
                <Tag className="size-3" /> {p.filters.tag} <X className="size-3" />
              </Link>
            )}
            <div className="relative ml-auto w-64">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name, number, tag…" className="pl-7" aria-label="Filter projects" />
            </div>
            <div className="flex rounded-md border border-border bg-panel-2 p-0.5" role="group" aria-label="Project state">
              {(["ACTIVE", "ARCHIVED"] as const).map((s) => (
                <Link key={s} href={href({ state: s })} aria-pressed={p.filters.state === s} className={cn("flex h-6 items-center gap-1 rounded px-2 text-2xs font-medium", p.filters.state === s ? "bg-panel text-fg shadow-sm" : "text-muted hover:text-fg")}>
                  {s === "ARCHIVED" && <Archive className="size-3" />}
                  {s === "ACTIVE" ? "Active" : "Archived"}
                </Link>
              ))}
            </div>
          </div>
          {p.projects.length === 0 ? (
            filtered || p.filters.state === "ARCHIVED" ? (
              <Empty icon={<Search />} title={p.filters.state === "ARCHIVED" && !filtered ? "No archived projects" : "No projects match"} action={filtered ? <Button asChild><Link href={href({ folder: null, tag: null, q: "", view: "all", status: null })}>Clear filters</Link></Button> : undefined}>
                {p.filters.state === "ARCHIVED" ? "Projects you archive from their Settings tab appear here." : "Try another folder, tag or search term."}
              </Empty>
            ) : (
              <Empty
                icon={<FolderKanban />}
                title={p.canCreate ? "Create your first project" : "No projects shared with you yet"}
                action={
                  p.canCreate ? (
                    <div className="flex gap-2">
                      <ImportQetButton folders={p.folders} currentFolder={null} />
                      <Button variant="primary" onClick={() => setNewOpen(true)}>
                        <Plus /> New project
                      </Button>
                    </div>
                  ) : undefined
                }
              >
                {p.canCreate ? "Start from a blank drawing or a project template, or import a .volt or QElectroTech .qet project file." : "Projects appear here once your role lets you open them. Ask your Volt admin for a role."}
              </Empty>
            )
          ) : (
            <ProjectList projects={p.projects} folders={p.folders} />
          )}
        </div>
      </div>
      {newOpen && <NewProjectDialog onClose={() => setNewOpen(false)} folders={p.folders} templates={p.templates} currentFolder={p.filters.folder} defaultScheme={p.defaultScheme} />}
    </div>
  );
}

function SideLink({ href, active, icon, label, count }: { href: string; active: boolean; icon: React.ReactNode; label: string; count?: number }) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-xs [&_svg]:size-3.5", active ? "bg-hover font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg")}>
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-2xs text-muted tabular-nums">{count}</span>}
    </Link>
  );
}

function FolderTree({ folders, active, href, canEdit }: { folders: FolderRow[]; active: string | null; href: (id: string) => string; canEdit: boolean }) {
  const [run] = useMutation();
  const [dlg, setDlg] = React.useState<{ mode: "new" | "rename" | "delete"; folder?: FolderRow; parentId?: string | null } | null>(null);
  const [name, setName] = React.useState("");
  const kids = (pid: string | null) => folders.filter((f) => f.parentId === pid);
  const render = (pid: string | null, depth: number): React.ReactNode =>
    kids(pid).map((f) => (
      <li key={f.id}>
        <div className={cn("group flex h-7 items-center rounded-md pr-1 text-xs", active === f.id ? "bg-hover font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg")} style={{ paddingLeft: 8 + depth * 12 }}>
          <Link href={href(f.id)} className="flex min-w-0 flex-1 items-center gap-2 [&_svg]:size-3.5" aria-current={active === f.id ? "page" : undefined}>
            {active === f.id ? <FolderOpen /> : <Folder />}
            <span className="truncate">{f.name}</span>
            <span className="ml-auto text-2xs text-muted tabular-nums">{f.count || ""}</span>
          </Link>
          {canEdit && (
            <Menu>
              <MenuTrigger asChild>
                <button className="ml-1 rounded p-0.5 text-subtle opacity-0 hover:bg-panel hover:text-fg focus:opacity-100 group-hover:opacity-100" aria-label={`Folder actions for ${f.name}`}>
                  <MoreHorizontal className="size-3.5" />
                </button>
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => (setName(""), setDlg({ mode: "new", parentId: f.id }))}>
                  <FolderPlus /> New subfolder
                </MenuItem>
                <MenuItem onSelect={() => (setName(f.name), setDlg({ mode: "rename", folder: f }))}>
                  <Pencil /> Rename
                </MenuItem>
                <MenuSeparator />
                <MenuItem danger onSelect={() => setDlg({ mode: "delete", folder: f })}>
                  <Trash2 /> Delete folder
                </MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
        {kids(f.id).length > 0 && <ul>{render(f.id, depth + 1)}</ul>}
      </li>
    ));
  const save = async () => {
    if (!dlg || !name.trim()) return;
    const ok = await run(
      () => (dlg.mode === "new" ? api("/api/folders", { method: "POST", json: { name, parentId: dlg.parentId ?? null } }) : api(`/api/folders/${dlg.folder!.id}`, { method: "PATCH", json: { name } })),
      dlg.mode === "new" ? "Folder created" : "Folder renamed",
    );
    if (ok) setDlg(null);
  };
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between px-2 pb-1">
        <p className="text-2xs font-semibold uppercase tracking-wide text-muted">Folders</p>
        {canEdit && (
          <Tip content="New folder">
            <button onClick={() => (setName(""), setDlg({ mode: "new", parentId: null }))} className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg" aria-label="New folder">
              <FolderPlus className="size-3.5" />
            </button>
          </Tip>
        )}
      </div>
      {folders.length === 0 ? <p className="px-2 text-2xs text-muted">{canEdit ? "Group projects into folders — create one with +." : "No folders."}</p> : <ul>{render(null, 0)}</ul>}
      {dlg && dlg.mode !== "delete" && (
        <PromptDialog open onOpenChange={(o) => !o && setDlg(null)} title={dlg.mode === "new" ? "New folder" : "Rename folder"} confirmLabel={dlg.mode === "new" ? "Create" : "Rename"} onConfirm={save}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Folder name" aria-label="Folder name" maxLength={120} />
        </PromptDialog>
      )}
      {dlg?.mode === "delete" && (
        <PromptDialog
          open
          danger
          onOpenChange={(o) => !o && setDlg(null)}
          title={`Delete folder “${dlg.folder!.name}”?`}
          description="Projects and subfolders inside it move to the parent folder. No project is deleted."
          confirmLabel="Delete folder"
          onConfirm={async () => {
            if (await run(() => api(`/api/folders/${dlg.folder!.id}`, { method: "DELETE" }), "Folder deleted")) setDlg(null);
          }}
        />
      )}
    </div>
  );
}

const STAGES: { id: Stage; label: string; dot: string }[] = [
  { id: "draft", label: "Draft", dot: "bg-subtle" },
  { id: "review", label: "In review", dot: "bg-accent" },
  { id: "released", label: "Released", dot: "bg-success" },
];

type SortKey = "name" | "updated" | "status";
const STATUS_ORDER: Record<string, number> = { IN_REVIEW: 0, APPROVED: 1, CHANGES_REQUESTED: 2, DRAFT: 3, RELEASED: 4, SIGNED: 5 };

/**
 * The project list: one row per project, click opens the project page (versions, reviews, access);
 * the pencil opens its working drawing directly.
 */
function ProjectList({ projects, folders }: { projects: ProjectRow[]; folders: FolderRow[] }) {
  const router = useRouter();
  const [run] = useMutation();
  const live = useLivePeople(projects.map((p) => p.id));
  const [sort, setSort] = React.useState<{ key: SortKey; dir: 1 | -1 }>({ key: "updated", dir: -1 });
  const fname = (id: string | null) => (id ? folders.find((f) => f.id === id)?.name : null);
  const rows = React.useMemo(() => {
    const r = [...projects];
    const cmp: Record<SortKey, (a: ProjectRow, b: ProjectRow) => number> = {
      name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
      updated: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
      status: (a, b) => (STATUS_ORDER[a.latest?.status ?? ""] ?? 9) - (STATUS_ORDER[b.latest?.status ?? ""] ?? 9),
    };
    return r.sort((a, b) => cmp[sort.key](a, b) * sort.dir || a.name.localeCompare(b.name));
  }, [projects, sort]);
  const head = (key: SortKey, label: string, className?: string) => (
    <th className={className} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : key === "name" ? 1 : -1 }))}>
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
  return (
    <div className="px-4 py-3">
      <div className="overflow-hidden rounded-lg border border-border bg-panel">
        <table className="w-full border-collapse text-xs" aria-label="Projects">
          <thead className="bg-panel-2 text-2xs font-medium text-subtle [&_th]:h-8 [&_th]:border-b [&_th]:border-border [&_th]:px-3 [&_th]:text-left [&_th]:font-medium">
            <tr>
              <th className="w-8 !pr-0" aria-label="Favorite" />
              {head("name", "Project")}
              <th className="hidden w-40 lg:table-cell">Folder</th>
              {head("status", "Latest version", "w-44")}
              <th className="hidden w-32 md:table-cell">Released</th>
              <th className="hidden w-36 xl:table-cell">Created by</th>
              {head("updated", "Updated", "w-24 text-right")}
              <th className="w-16" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const go = () => router.push(`/projects/${p.id}`);
              return (
                <tr
                  key={p.id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button")) return;
                    if (e.metaKey || e.ctrlKey) window.open(`/projects/${p.id}`, "_blank");
                    else go();
                  }}
                  className="group cursor-pointer border-b border-border last:border-b-0 hover:bg-panel-2 [&_td]:px-3 [&_td]:py-2"
                >
                  <td className="!pr-0">
                    <button
                      onClick={() => run(() => api(`/api/projects/${p.id}/favorite`, { method: "POST" }))}
                      aria-label={p.favorite ? `Remove ${p.name} from favorites` : `Add ${p.name} to favorites`}
                      aria-pressed={p.favorite}
                      className={cn("rounded p-1 hover:bg-hover", p.favorite ? "text-amber-500" : "text-subtle opacity-40 hover:text-fg group-hover:opacity-100")}
                    >
                      <Star className="size-3.5" fill={p.favorite ? "currentColor" : "none"} />
                    </button>
                  </td>
                  <td className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <Link href={`/projects/${p.id}`} prefetch={false} className="truncate text-[13px] font-medium text-fg hover:underline focus-visible:underline">
                        {p.name}
                      </Link>
                      {p.number && <span className="shrink-0 font-mono text-2xs text-muted">{p.number}</span>}
                      {p.restricted && (
                        <Tip content="Restricted — only people on its access list">
                          <Lock className="size-3 shrink-0 text-warning" aria-label="Restricted" />
                        </Tip>
                      )}
                      <LiveStack people={live[p.id]} size={18} />
                      <span className="hidden min-w-0 flex-wrap gap-1 2xl:flex">
                        {p.tags.slice(0, 3).map((t) => (
                          <Badge key={t}>{t}</Badge>
                        ))}
                      </span>
                    </div>
                    {p.description && <p className="mt-0.5 max-w-xl truncate text-2xs text-muted">{p.description}</p>}
                  </td>
                  <td className="hidden text-2xs text-muted lg:table-cell">
                    {fname(p.folderId) ? (
                      <span className="inline-flex max-w-full items-center gap-1 truncate">
                        <Folder className="size-3 shrink-0" /> {fname(p.folderId)}
                      </span>
                    ) : (
                      <span className="text-subtle">—</span>
                    )}
                  </td>
                  <td>
                    {p.latest ? (
                      <span className="flex items-center gap-1.5">
                        <span className="font-mono text-2xs font-semibold">v{p.latest.label}</span>
                        <StatusBadge status={p.latest.status} />
                      </span>
                    ) : (
                      <span className="text-2xs text-muted">No versions</span>
                    )}
                  </td>
                  <td className="hidden text-2xs md:table-cell">{p.released ? <span className="font-mono text-success">v{p.released.label}</span> : <span className="text-subtle">Not yet</span>}</td>
                  <td className="hidden truncate text-2xs text-muted xl:table-cell">{p.createdBy || "—"}</td>
                  <td className="text-right text-2xs text-muted tabular-nums" title={new Date(p.updatedAt).toLocaleString()}>
                    {relTime(p.updatedAt)}
                  </td>
                  <td>
                    <span className="flex items-center justify-end gap-0.5">
                      {p.openVersionId && (
                        <Tip content={p.latest ? `Open drawing v${p.latest.label}` : "Open drawing"}>
                          <Button size="icon-sm" variant="ghost" asChild className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                            <Link href={`/projects/${p.id}/v/${p.openVersionId}`} prefetch={false} aria-label={`Open the drawing of ${p.name}`}>
                              <PenLine />
                            </Link>
                          </Button>
                        </Tip>
                      )}
                      <ChevronRight className="size-3.5 text-subtle" aria-hidden />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 px-1 text-2xs text-subtle">
        {rows.length} project{rows.length === 1 ? "" : "s"} · click a project for its versions, reviews and access · <PenLine className="inline size-3" /> opens the drawing
      </p>
    </div>
  );
}
