"use client";
/** Data around the drawing that several panels need: the parts list, accepted findings, showing things on the canvas. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { api } from "@/lib/fetcher";
import { partIndex, type Part, type PartIndex } from "@/core/parts";
import type { AcceptedFinding } from "@/core/findings";
import { emptySel } from "@/core/ops";
import { useEditor } from "./store";
import type { EditorUI } from "./ui/context";

/* ---------- parts list ---------- */
type PartsState = { parts: Part[]; canEdit: boolean; canApprove: boolean; loaded: boolean; loading: Promise<void> | null };
const usePartsStore = create<PartsState>(() => ({ parts: [], canEdit: false, canApprove: false, loaded: false, loading: null }));

export function loadParts(force = false): Promise<void> {
  const s = usePartsStore.getState();
  if (s.loading) return s.loading;
  if (s.loaded && !force) return Promise.resolve();
  const p = api<{ parts: Part[]; canEdit: boolean; canApprove: boolean }>("/api/parts")
    .then((r) => usePartsStore.setState({ ...r, loaded: true }))
    // without the list everything works as before: part numbers stay as they are written
    .catch(() => usePartsStore.setState({ loaded: true }))
    .finally(() => usePartsStore.setState({ loading: null }));
  usePartsStore.setState({ loading: p });
  return p;
}
export function useParts(): { parts: Part[]; index: PartIndex; canEdit: boolean; canApprove: boolean; loaded: boolean } {
  const { parts, canEdit, canApprove, loaded } = usePartsStore();
  useEffect(() => void loadParts(), []);
  const index = useMemo(() => partIndex(parts), [parts]);
  return { parts, index, canEdit, canApprove, loaded };
}

/* ---------- accepted findings ---------- */
const useAcceptedStore = create<{ versionId: string | null; accepted: AcceptedFinding[]; canAccept: boolean }>(() => ({ versionId: null, accepted: [], canAccept: false }));

export async function loadAccepted(versionId: string) {
  const r = await api<{ accepted: AcceptedFinding[]; canAccept: boolean }>(`/api/versions/${versionId}/findings`).catch(() => ({ accepted: [], canAccept: false }));
  useAcceptedStore.setState({ versionId, ...r });
}
export function useAccepted() {
  const versionId = useEditor((s) => s.version?.versionId ?? null);
  const st = useAcceptedStore();
  useEffect(() => {
    if (versionId) void loadAccepted(versionId);
  }, [versionId]);
  const reload = useCallback(() => (versionId ? loadAccepted(versionId) : Promise.resolve()), [versionId]);
  return { accepted: st.versionId === versionId ? st.accepted : [], canAccept: st.canAccept, reload };
}

/* ---------- showing things ---------- */
/** select components / wires and bring them into view, on whatever sheet they are */
export function showOnDrawing(ui: Pick<EditorUI, "engine">, ids: string[], pageId?: string | null) {
  const s = useEditor.getState();
  const page = s.doc.pages.find((p) => p.id === pageId) ?? s.doc.pages.find((p) => p.elements.some((e) => ids.includes(e.id)) || p.wires.some((w) => ids.includes(w.id)));
  if (!page) return;
  if (page.id !== s.pageId) s.setPage(page.id);
  const sel = emptySel();
  for (const id of ids) {
    if (page.elements.some((e) => e.id === id)) sel.elements.push(id);
    else if (page.wires.some((w) => w.id === id)) sel.wires.push(id);
  }
  requestAnimationFrame(() => {
    useEditor.getState().setSel(sel);
    if (sel.elements.length || sel.wires.length) ui.engine.current?.zoomToSelection();
  });
}

/** a value that follows another one a little later (checks while typing) */
export function useLater<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
