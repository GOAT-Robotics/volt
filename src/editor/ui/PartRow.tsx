"use client";
/** The part of a component (or several): is it in the parts list, and choosing one from it. */
import { useMemo, useState } from "react";
import { BadgeCheck, Search, TriangleAlert } from "lucide-react";
import { useEditor } from "../store";
import { useParts } from "../data";
import { useEditorUI } from "./context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge, Popover, PopoverContent, PopoverTrigger } from "@/components/ui/misc";
import { matchPart, partKey, type Part } from "@/core/parts";
import { applyPart } from "@/core/part-apply";

/** what the parts list says about a part number; nothing when the organization keeps no list */
export function PartStatus({ text, manufacturer }: { text: string; manufacturer?: string }) {
  const { parts, index } = useParts();
  if (!parts.length || !text.trim()) return null;
  const m = matchPart(index, text);
  if (!m) return <span className="text-2xs text-subtle">Not in the parts list</span>;
  if (m.part.status === "OBSOLETE")
    return (
      <span className="flex items-center gap-1 text-2xs text-danger">
        <TriangleAlert className="size-3" /> Obsolete part
      </span>
    );
  if (m.part.partNumber !== text || (m.part.manufacturer && manufacturer !== undefined && m.part.manufacturer !== manufacturer)) return <span className="text-2xs text-warning">In the parts list as {[m.part.manufacturer, m.part.partNumber].filter(Boolean).join(" ")}</span>;
  return (
    <span className="flex items-center gap-1 text-2xs text-muted">
      <BadgeCheck className={m.part.status === "APPROVED" ? "size-3 shrink-0 text-success" : "size-3 shrink-0 text-subtle"} /> {m.part.status === "APPROVED" ? "Approved part" : "In the parts list, not approved"}
    </span>
  );
}

export function PartPicker({ ids, label = "Choose…" }: { ids: string[]; label?: string }) {
  const { parts } = useParts();
  const ui = useEditorUI();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const found = useMemo(() => {
    const t = q.trim().toLowerCase(), k = partKey(q);
    return parts.filter((p) => p.status !== "OBSOLETE" && (!t || [p.partNumber, p.manufacturer, p.name, p.category, p.rating].join(" ").toLowerCase().includes(t) || (!!k && [p.partNumber, ...p.aliases].some((a) => partKey(a).includes(k))))).sort((a, b) => Number(b.status === "APPROVED") - Number(a.status === "APPROVED"));
  }, [parts, q]);
  if (!parts.length) return null;
  const take = (p: Part) => {
    let n = 0;
    useEditor.getState().apply("Choose part", (d) => void (n = applyPart(d, ids, p)));
    setOpen(false);
    if (ids.length > 1) ui.toast(`${n} component${n === 1 ? "" : "s"} set to ${p.partNumber}`);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="secondary">
          <Search /> {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b border-border p-2">
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="Part number, name or rating" aria-label="Find a part" />
        </div>
        <ul className="max-h-72 overflow-auto p-1">
          {found.slice(0, 60).map((p) => (
            <li key={p.id}>
              <button className="w-full rounded-md px-2 py-1.5 text-left hover:bg-hover" onClick={() => take(p)}>
                <span className="flex items-center gap-1.5 text-xs">
                  <span className="truncate font-medium">{p.partNumber}</span>
                  <span className="truncate text-muted">{p.manufacturer}</span>
                  {p.status !== "APPROVED" && <Badge className="ml-auto">not approved</Badge>}
                </span>
                <span className="block truncate text-2xs text-subtle">{[p.name, p.rating].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
          {!found.length && <li className="px-2 py-3 text-center text-xs text-subtle">No parts match.</li>}
          {found.length > 60 && <li className="px-2 py-1 text-2xs text-subtle">{found.length - 60} more. Type to narrow it down.</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
