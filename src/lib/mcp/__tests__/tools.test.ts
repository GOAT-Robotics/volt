import { it, expect, vi } from "vitest";
import { z } from "zod";
vi.mock("@/lib/db", () => ({ db: {}, J: { parse: (s: string, f: unknown) => { try { return JSON.parse(s); } catch { return f; } } } }));
vi.mock("@/lib/session", () => ({ HttpError: class extends Error {}, can: () => true, assertCan: () => {}, loadProject: async () => ({}), ctxForUser: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => {}, AUDIT_LABELS: {} }));
vi.mock("@/lib/notify", () => ({ notify: async () => {}, rows: () => [], when: () => "" }));
vi.mock("@/lib/og/raster", () => ({ svgToPng: () => new Uint8Array() }));
// the tool modules pull in the database, the session and the rasteriser: not needed to list tools
it("every tool has a unique name and an input schema MCP clients can read", async () => {
  const { TOOLS } = await import("../tools");
  const names = TOOLS.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
  for (const t of TOOLS) z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" });
  const library = TOOLS.filter((t) => t.area === "Library & blocks").map((t) => t.name);
  for (const n of ["search_library", "get_library_component", "update_library_component", "library_workflow", "share_library_component", "duplicate_library_component", "delete_library_component", "manage_library_documents"]) expect(library).toContain(n);
  // reading the library never needs an edit token; everything that changes it does
  expect(TOOLS.filter((t) => t.area === "Library & blocks" && t.access === "read").map((t) => t.name)).toEqual(["search_library", "get_library_component"]);
});
