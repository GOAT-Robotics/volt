"use client";
/** What the ERP knows about the parts of released drawings: item code, stock, what is on order and what orders need. */
import { useMemo, useState } from "react";
import { Warehouse } from "lucide-react";
import { PageHeader } from "@/components/shell/AppShell";
import { Input } from "@/components/ui/input";
import { Badge, Empty, Table } from "@/components/ui/misc";
import { partKey } from "@/core/parts";

export type ErpPartRow = { key: string; code: string; name: string; unit: string; stock: number | null; coming: number | null; needed: number | null; cost: number | null; due: string | null; href: string | null; seenAt: string };
const n = (x: number | null) => (x === null ? "" : x.toLocaleString("en-IN", { maximumFractionDigits: 3 }));

export function ErpView({ parts }: { parts: ErpPartRow[] }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase(), k = partKey(q);
    return parts.filter((p) => !t || `${p.code} ${p.name}`.toLowerCase().includes(t) || (!!k && p.key.includes(k)));
  }, [parts, q]);
  const at = parts.reduce((a, p) => (p.seenAt > a ? p.seenAt : a), "");
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="ERP stock" description="Parts of released drawings with their stock and orders in the ERP. Changes are made in the ERP." />
      <div className="flex-1 overflow-auto p-4">
        {!parts.length ? (
          <Empty icon={<Warehouse />} title="Nothing from the ERP yet">
            Parts appear here once a product in the ERP uses a released drawing.
          </Empty>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Part number, item code or name" className="w-72" aria-label="Find parts" />
              <span className="ml-auto text-2xs text-subtle">
                {shown.length} part{shown.length === 1 ? "" : "s"}, sent {new Date(at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border bg-panel">
              <Table>
                <thead>
                  <tr>
                    <th>Item in the ERP</th>
                    <th className="text-right">Free in store</th>
                    <th className="text-right">On order</th>
                    <th>Next arrival</th>
                    <th className="text-right">Needed by orders</th>
                    <th className="text-right">Cost, ₹</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, 500).map((p) => (
                    <tr key={p.key}>
                      <td>
                        {p.href ? (
                          <a href={p.href} target="_blank" rel="noreferrer" className="font-medium hover:text-accent hover:underline">
                            {p.name}
                          </a>
                        ) : (
                          <span className="font-medium">{p.name}</span>
                        )}
                        <span className="block text-2xs text-subtle">{p.code}</span>
                      </td>
                      <td className="text-right tabular-nums">
                        {n(p.stock)} {p.unit}
                      </td>
                      <td className="text-right tabular-nums">{n(p.coming || null)}</td>
                      <td>{p.due ? new Date(`${p.due}T00:00:00`).toLocaleDateString("en-IN", { dateStyle: "medium" }) : ""}</td>
                      <td className="text-right tabular-nums">{n(p.needed || null)}</td>
                      <td className="text-right tabular-nums">{n(p.cost)}</td>
                      <td>{(p.needed ?? 0) > (p.stock ?? 0) + (p.coming ?? 0) && <Badge tone="warning">Short</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            {shown.length > 500 && <p className="text-2xs text-subtle">The first 500 are shown. Search to find the others.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
