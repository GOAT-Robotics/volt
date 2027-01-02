"use client";
/** The organization's parts list: agreed part numbers, their other spellings, approval, prices and where they are used. */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { BadgeCheck, ExternalLink, PackageSearch, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Badge, Checkbox, Empty, Spinner, Table, TabsList, TabsRoot, TabsTrigger, type Tone } from "@/components/ui/misc";
import { PromptDialog, TagInput } from "@/components/volt/common";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { partKey, type Part, type PartGroup, type PartStatus } from "@/core/parts";

const STATUS: Record<PartStatus, { label: string; tone: Tone }> = { DRAFT: { label: "Not approved", tone: "neutral" }, APPROVED: { label: "Approved", tone: "success" }, OBSOLETE: { label: "Obsolete", tone: "danger" } };
const EMPTY: Omit<Part, "id"> = { partNumber: "", manufacturer: "", name: "", category: "", rating: "", supplier: "", supplierPartNumber: "", unit: "pcs", price: null, currency: "", loadA: null, termination: "", url: "", notes: "", aliases: [], status: "DRAFT" };
type Draft = Omit<Part, "id"> & { id?: string };
type Suggest = { groups: PartGroup[]; projects: number; listed: number };

export function PartsView() {
  const [data, setData] = useState<{ parts: Part[]; canEdit: boolean; canApprove: boolean } | null>(null);
  const [tab, setTab] = useState("list");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<PartStatus | "">("");
  const [category, setCategory] = useState("");
  const [edit, setEdit] = useState<Draft | null>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [limit, setLimit] = useState(200);

  const load = useCallback(async () => {
    try {
      setData(await api("/api/parts"));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  const loadSuggest = useCallback(async () => {
    try {
      setSuggest(await api<Suggest>("/api/parts/suggest"));
    } catch (e) {
      toast.error((e as Error).message);
      setSuggest({ groups: [], projects: 0, listed: 0 });
    }
  }, []);
  useEffect(() => void load(), [load]);
  // reads every drawing: only when it is looked at
  useEffect(() => {
    if (tab === "add" && !suggest) void loadSuggest();
  }, [tab, suggest, loadSuggest]);

  const categories = useMemo(() => [...new Set((data?.parts ?? []).map((p) => p.category).filter(Boolean))].sort(), [data]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase(), k = partKey(q);
    return (data?.parts ?? []).filter((p) => (!status || p.status === status) && (!category || p.category === category) && (!t || [p.partNumber, p.manufacturer, p.name, p.category, p.rating, p.supplier, p.supplierPartNumber, ...p.aliases].join(" ").toLowerCase().includes(t) || (!!k && [p.partNumber, ...p.aliases].some((a) => partKey(a).includes(k)))));
  }, [data, q, status, category]);

  if (!data)
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Parts"
        description="One record per part you buy. Drawings may spell a part number differently; the parts list says which is the agreed one."
        actions={
          data.canEdit && (
            <Button variant="primary" onClick={() => setEdit({ ...EMPTY })}>
              <Plus /> New part
            </Button>
          )
        }
      />
      <div className="border-b border-border bg-panel px-6 pt-2">
        <TabsRoot value={tab} onValueChange={setTab}>
          <TabsList className="border-0">
            <TabsTrigger value="list">Parts list ({data.parts.length})</TabsTrigger>
            <TabsTrigger value="add">To add from drawings{suggest ? ` (${suggest.groups.length})` : ""}</TabsTrigger>
          </TabsList>
        </TabsRoot>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {tab === "add" ? (
          <ToAdd suggest={suggest} canEdit={data.canEdit} canApprove={data.canApprove} onEdit={(g) => setEdit(fromGroup(g))} reload={() => Promise.all([load(), loadSuggest()]).then(() => undefined)} />
        ) : !data.parts.length ? (
          <Empty
            icon={<PackageSearch />}
            title="No parts yet"
            action={
              data.canEdit && (
                <Button variant="primary" onClick={() => setTab("add")}>
                  Collect them from your drawings
                </Button>
              )
            }
          >
            Volt can collect the part numbers your drawings already use, with every spelling it finds.
          </Empty>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Part number, spelling, manufacturer or name" className="w-72" aria-label="Find parts" />
              <NativeSelect value={status} onChange={(e) => setStatus(e.target.value as PartStatus | "")} className="w-36" aria-label="Status">
                <option value="">Any status</option>
                {(Object.keys(STATUS) as PartStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS[s].label}
                  </option>
                ))}
              </NativeSelect>
              {categories.length > 0 && (
                <NativeSelect value={category} onChange={(e) => setCategory(e.target.value)} className="w-44" aria-label="Category">
                  <option value="">Every category</option>
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </NativeSelect>
              )}
              <span className="ml-auto text-2xs text-subtle">
                {shown.length} part{shown.length === 1 ? "" : "s"}
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border bg-panel">
              <Table>
                <thead>
                  <tr>
                    <th>Part number</th>
                    <th>Manufacturer</th>
                    <th>Name</th>
                    <th>Rating</th>
                    <th>Supplier</th>
                    <th className="text-right">Price</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, limit).map((p) => (
                    <tr key={p.id}>
                      <td>
                        <button className="text-left font-medium hover:text-accent hover:underline" onClick={() => setEdit(p)}>
                          {p.partNumber}
                        </button>
                        {p.aliases.length > 0 && (
                          <span className="block max-w-60 truncate text-2xs text-subtle" title={p.aliases.join(", ")}>
                            also {p.aliases.join(", ")}
                          </span>
                        )}
                      </td>
                      <td>{p.manufacturer}</td>
                      <td className="max-w-72 truncate" title={p.name}>
                        {p.name}
                      </td>
                      <td>{p.rating}</td>
                      <td>
                        {p.supplier} {p.supplierPartNumber && <span className="text-2xs text-subtle">{p.supplierPartNumber}</span>}
                      </td>
                      <td className="whitespace-nowrap text-right tabular">{p.price !== null ? `${p.price} ${p.currency}` : ""}</td>
                      <td>
                        <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                      </td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={7} className="text-center text-subtle">
                        No parts match.
                      </td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </div>
            {shown.length > limit && (
              <div className="text-center">
                <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 200)}>
                  Show more
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      {edit && (
        <PartDialog
          key={edit.id ?? edit.partNumber}
          start={edit}
          canEdit={data.canEdit}
          canApprove={data.canApprove}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            void load();
            if (suggest) void loadSuggest();
          }}
        />
      )}
    </div>
  );
}

const fromGroup = (g: PartGroup): Draft => ({ ...EMPTY, partNumber: g.partNumber, manufacturer: g.manufacturer, name: g.name, rating: g.rating, supplier: g.supplier, aliases: g.aliases });

function ToAdd({ suggest, canEdit, canApprove, onEdit, reload }: { suggest: Suggest | null; canEdit: boolean; canApprove: boolean; onEdit: (g: PartGroup) => void; reload: () => Promise<void> }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!suggest) return <Spinner />;
  if (!suggest.groups.length) return <Empty icon={<BadgeCheck />} title="Nothing to add">{suggest.projects ? `Every part number in the newest versions of ${suggest.projects} project${suggest.projects === 1 ? "" : "s"} is in the parts list.` : "No drawing uses part numbers yet."}</Empty>;
  // two manufacturers for one number: someone has to look first
  const clear = suggest.groups.filter((g) => g.manufacturers.length < 2);
  const todo = suggest.groups.filter((g) => picked.has(g.partNumber));
  const add = async () => {
    setBusy(true);
    let n = 0;
    const failed: string[] = [];
    for (const g of todo) {
      try {
        const { id: _id, ...part } = { ...fromGroup(g), status: approve ? "APPROVED" : "DRAFT" };
        await api("/api/parts", { method: "POST", json: part });
        n++;
      } catch (e) {
        failed.push(`${g.partNumber}: ${(e as Error).message}`);
      }
    }
    setPicked(new Set());
    setBusy(false);
    if (n) toast.success(`${n} part${n === 1 ? "" : "s"} added`);
    if (failed.length) toast.error(failed.slice(0, 3).join("\n") + (failed.length > 3 ? `\nand ${failed.length - 3} more` : ""));
    await reload();
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs text-muted">
          From the newest version of {suggest.projects} project{suggest.projects === 1 ? "" : "s"}. Spellings of the same part are grouped.
        </p>
        {canEdit && (
          <div className="ml-auto flex items-center gap-3">
            {canApprove && (
              <label className="flex items-center gap-1.5 text-xs">
                <Checkbox checked={approve} onCheckedChange={(x) => setApprove(!!x)} /> Approve them too
              </label>
            )}
            <Button variant="primary" disabled={!todo.length || busy} onClick={add}>
              {busy ? <Spinner /> : <Plus />} Add {todo.length || ""} part{todo.length === 1 ? "" : "s"}
            </Button>
          </div>
        )}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-panel">
        <Table className="[&_td]:py-1.5 [&_td]:align-top">
          <thead>
            <tr>
              {canEdit && (
                <th className="w-6">
                  <Checkbox checked={clear.length > 0 && clear.every((g) => picked.has(g.partNumber))} onCheckedChange={(x) => setPicked(x ? new Set(clear.map((g) => g.partNumber)) : new Set())} aria-label="Tick every part with one manufacturer" />
                </th>
              )}
              <th>Part number</th>
              <th>Manufacturer</th>
              <th>Name</th>
              <th>Used in</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {suggest.groups.map((g) => (
              <tr key={g.partNumber}>
                {canEdit && (
                  <td>
                    <Checkbox
                      checked={picked.has(g.partNumber)}
                      onCheckedChange={(x) => {
                        const n = new Set(picked);
                        if (x) n.add(g.partNumber);
                        else n.delete(g.partNumber);
                        setPicked(n);
                      }}
                      aria-label={`Tick ${g.partNumber}`}
                    />
                  </td>
                )}
                <td>
                  <span className="font-medium">{g.partNumber}</span>
                  {g.aliases.length > 0 && <span className="block max-w-72 text-2xs text-subtle">also {g.aliases.join(", ")}</span>}
                </td>
                <td>
                  {g.manufacturer || <span className="text-warning">none</span>}
                  {g.manufacturers.length > 1 && <span className="block text-2xs text-warning">drawings name {g.manufacturers.join(" and ")}</span>}
                </td>
                <td className="max-w-72">
                  {g.name}
                  {g.rating && <span className="block text-2xs text-muted">{g.rating}</span>}
                </td>
                <td className="text-2xs text-muted">
                  {g.uses.slice(0, 3).map((u) => (
                    <span key={u.project} className="block">
                      {u.project} ({u.qty})
                    </span>
                  ))}
                  {g.uses.length > 3 && <span>and {g.uses.length - 3} more</span>}
                </td>
                <td className="text-right">
                  {canEdit && (
                    <Button size="xs" variant="ghost" onClick={() => onEdit(g)}>
                      Edit and add…
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </div>
  );
}

function PartDialog({ start, canEdit, canApprove, onClose, onSaved }: { start: Draft; canEdit: boolean; canApprove: boolean; onClose: () => void; onSaved: () => void }) {
  const [p, setP] = useState<Draft>(start);
  const [price, setPrice] = useState(start.price === null ? "" : String(start.price));
  const [load, setLoad] = useState(start.loadA === null ? "" : String(start.loadA));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const [usage, setUsage] = useState<{ projectId: string; versionId: string; project: string; label: string; qty: number; spellings: string[] }[] | null>(null);
  // an approved part: spellings and notes stay open to everyone who edits parts
  const locked = !canEdit || (start.status === "APPROVED" && !canApprove && !!start.id);
  const up = (patch: Partial<Draft>) => setP({ ...p, ...patch });
  useEffect(() => {
    if (start.id)
      api<{ usage: NonNullable<typeof usage> }>(`/api/parts/${start.id}/usage`)
        .then((r) => setUsage(r.usage))
        .catch(() => setUsage([]));
  }, [start.id]);
  const number = (t: string): number | null | undefined => {
    if (!t.trim()) return null;
    const n = Number(t.trim().replace(",", "."));
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const save = async () => {
    const pr = number(price), la = number(load);
    if (pr === undefined) return setError("Price: write a number, e.g. 12.50");
    if (la === undefined) return setError("Current: write amperes as a number, e.g. 0.35");
    setBusy(true);
    setError("");
    try {
      const { id, ...rest } = { ...p, price: pr, loadA: la };
      await api(id ? `/api/parts/${id}` : "/api/parts", { method: id ? "PATCH" : "POST", json: rest });
      toast.success(id ? "Part saved" : "Part added");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const text = (k: "partNumber" | "manufacturer" | "name" | "category" | "rating" | "supplier" | "supplierPartNumber" | "unit" | "currency" | "termination" | "url", label: string, o: { hint?: string; placeholder?: string; className?: string } = {}) => (
    <Field label={label} hint={o.hint} className={o.className}>
      <Input value={p[k]} disabled={locked} placeholder={o.placeholder} onChange={(e) => up({ [k]: e.target.value })} aria-label={label} />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={start.id ? start.partNumber : "New part"} description={locked && canEdit ? "Approved: a library approver changes it. You can add other spellings and notes." : undefined} wide>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {text("partNumber", "Part number", { placeholder: "As you order it", hint: "The one spelling drawings should use." })}
            {text("manufacturer", "Manufacturer")}
            {text("name", "Name", { placeholder: "e.g. Relay module 24 V DC, 1 changeover", className: "col-span-2" })}
            {text("category", "Category", { placeholder: "e.g. Relays" })}
            {text("rating", "Rating", { placeholder: "e.g. 24 V DC, 6 A" })}
          </div>
          <Field label="Other spellings" hint="Order number, type code, how older drawings write it. Case, spaces and dashes do not matter.">
            <TagInput value={p.aliases} onChange={(aliases) => canEdit && up({ aliases })} placeholder="Add a spelling…" />
          </Field>
          <div className="grid grid-cols-4 gap-3">
            {text("supplier", "Supplier")}
            {text("supplierPartNumber", "Supplier part no.")}
            <Field label="Price per unit">
              <Input value={price} disabled={locked} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" aria-label="Price per unit" />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              {text("currency", "Currency", { placeholder: "INR" })}
              {text("unit", "Unit")}
            </div>
            <Field label="Draws (A)" hint="For the load check.">
              <Input value={load} disabled={locked} onChange={(e) => setLoad(e.target.value)} inputMode="decimal" aria-label="Current it draws in amperes" />
            </Field>
            {text("termination", "Wire ends", { placeholder: "e.g. Ferrule 1.5 mm²", hint: "For the harness pack." })}
            {text("url", "Link", { placeholder: "https://…", className: "col-span-2" })}
          </div>
          <Field label="Notes">
            <Textarea rows={2} value={p.notes} disabled={!canEdit} onChange={(e) => up({ notes: e.target.value })} maxLength={4000} aria-label="Notes" />
          </Field>
          <Field label="Status" hint={canApprove ? undefined : "Library approvers approve parts."}>
            <NativeSelect value={p.status} disabled={!canApprove} onChange={(e) => up({ status: e.target.value as PartStatus })} className="w-44" aria-label="Status">
              {(Object.keys(STATUS) as PartStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS[s].label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {start.id && (
            <div>
              <p className="mb-1 text-xs font-medium">Used in</p>
              {!usage ? (
                <Spinner />
              ) : !usage.length ? (
                <p className="text-2xs text-subtle">No newest version of a project uses it.</p>
              ) : (
                <ul className="max-h-40 divide-y divide-border overflow-auto rounded-md border border-border text-xs">
                  {usage.map((u) => (
                    <li key={u.projectId} className="flex items-center gap-2 px-2.5 py-1">
                      <Link href={`/projects/${u.projectId}/v/${u.versionId}`} className="font-medium hover:text-accent hover:underline">
                        {u.project} v{u.label}
                      </Link>
                      <span className="text-muted">{u.qty} pcs</span>
                      <span className="ml-auto truncate text-2xs text-subtle">{u.spellings.some((s) => s !== start.partNumber) ? `written ${u.spellings.join(", ")}` : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {error && <p className={cn("rounded-md border border-danger/25 bg-danger-soft px-2.5 py-1.5 text-xs text-danger")}>{error}</p>}
        </div>
        <DialogFooter className="justify-between">
          <div className="flex gap-1">
            {start.id && canEdit && (canApprove || start.status === "DRAFT") && (
              <Button variant="ghost" onClick={() => setRemove(true)}>
                <Trash2 /> Delete
              </Button>
            )}
            {start.url && (
              <Button variant="ghost" asChild>
                <a href={start.url} target="_blank" rel="noreferrer">
                  <ExternalLink /> Open link
                </a>
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              {canEdit ? "Cancel" : "Close"}
            </Button>
            {canEdit && (
              <Button variant="primary" disabled={busy || !p.partNumber.trim()} onClick={save}>
                {busy && <Spinner />} {start.id ? "Save" : "Add part"}
              </Button>
            )}
          </div>
        </DialogFooter>
        <PromptDialog
          open={remove}
          onOpenChange={setRemove}
          title={`Delete ${start.partNumber} from the parts list?`}
          description="Drawings keep the part number as it is written. For a part you no longer buy, set the status to Obsolete instead: drawings that use it are then reported."
          confirmLabel="Delete"
          danger
          onConfirm={async () => {
            try {
              await api(`/api/parts/${start.id}`, { method: "DELETE" });
              onSaved();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
