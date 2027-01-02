/**
 * Every automatic check of a drawing in one list — the electrical rule check, the drawing checks and
 * the load check — and the findings the team has accepted.
 *
 * Accepting a finding records "this is intended", with a reason and a name. It is kept with the project
 * (not in the drawing), so it holds for every later version and variant and for versions already in
 * review. A finding is recognised by its key: the rule, the components / wires concerned and the fact
 * found — never by names, so renumbering keeps it, while a different fact (another terminal, another
 * wire size) is a new finding that has to be looked at again.
 */
import type { Doc } from "./model";
import { checkElectrical, type ErcFinding } from "./erc";
import { checkLoads } from "./loads";
import type { PartIndex } from "./parts";
import { validateDoc, type Issue, type ValidateContext } from "./validate";

export type FindingLevel = "error" | "warning" | "info";
export type Finding = {
  key: string;
  level: FindingLevel;
  code: string;
  /** "drawing" for the drawing checks */
  category: ErcFinding["category"] | "drawing";
  message: string;
  suggestion: string;
  pageId?: string;
  ids: string[];
  anchor?: ErcFinding["anchor"];
};

export type AcceptedFinding = {
  id: string;
  key: string;
  code: string;
  level: string;
  /** the finding as it read when it was accepted */
  message: string;
  reason: string;
  by: string;
  at: string;
  /** version it was accepted on */
  version: string | null;
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** identity of a finding; `ids` in any order */
export function findingKey(f: { code: string; ids: string[]; fact?: string; message: string }): string {
  const ids = [...new Set(f.ids)].sort();
  // findings about nothing on the sheet (a cable, a symbol) are told apart by what they say
  return [f.code, ids.length ? ids.join(",") : norm(f.message), f.fact ?? ""].join("|").slice(0, 2000);
}

const ORDER: Record<FindingLevel, number> = { error: 0, warning: 1, info: 2 };

export const fromErc = (f: ErcFinding): Finding => ({ key: findingKey(f), level: f.level, code: f.code, category: f.category, message: f.message, suggestion: f.suggestion, pageId: f.pageId, ids: f.ids, anchor: f.anchor });
export const fromIssue = (i: Issue): Finding => ({ key: findingKey(i), level: i.level, code: i.code, category: "drawing", message: i.message, suggestion: "", pageId: i.pageId, ids: i.ids });

/** all checks, errors first; `skip` leaves out codes (layout notes that a review does not need) */
export function runChecks(doc: Doc, opts: { validate?: ValidateContext; skip?: string[]; /** parts list: load currents of parts */ parts?: PartIndex } = {}): Finding[] {
  const skip = new Set(opts.skip ?? []);
  const all = [...checkElectrical(doc).map(fromErc), ...checkLoads(doc, { parts: opts.parts }).map(fromErc), ...validateDoc(doc, opts.validate).map(fromIssue)].filter((f) => !skip.has(f.code));
  return all.sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}

/** drawing notes that are about looks or the library, not about the design */
export const LAYOUT_CODES = ["label.overlap", "lib.outdated", "page.duplicate"];

/** notes are only information, and labels that overlap are moved, not accepted */
export const mayBeAccepted = (f: Pick<Finding, "level" | "code">) => f.level !== "info" && f.code !== "label.overlap";

export function splitAccepted<T extends { key: string }>(findings: T[], accepted: Pick<AcceptedFinding, "key">[]): { open: T[]; accepted: T[] } {
  const keys = new Set(accepted.map((a) => a.key));
  const open: T[] = [], done: T[] = [];
  for (const f of findings) (keys.has(f.key) ? done : open).push(f);
  return { open, accepted: done };
}

export const countLevels = (list: { level: string }[]) => ({
  error: list.filter((f) => f.level === "error").length,
  warning: list.filter((f) => f.level === "warning").length,
  info: list.filter((f) => f.level === "info").length,
});

/** what a rule is about, for a list that puts its findings together */
export const RULE_TITLES: Record<string, string> = {
  "erc.prefix": "Reference letter does not match the component class",
  "erc.refFormat": "Reference with spaces or lower-case letters",
  "erc.multiNumber": "One conductor with several wire numbers",
  "erc.numberReuse": "Wire number used on separate conductors",
  "erc.sectionStep": "Smaller cross-section without protection in between",
  "erc.sectionMinPower": "Power conductor below the minimum cross-section",
  "erc.sectionMinControl": "Control conductor below the minimum cross-section",
  "erc.overcurrent": "Protective device too large for its conductors",
  "erc.peSection": "PE conductor too small",
  "erc.ratingMissing": "Protective device without a rated current",
  "erc.selfShort": "Terminals of one component wired together",
  "erc.short": "Short circuit",
  "erc.unwired": "Component without connections",
  "erc.deadEnd": "Conductor that ends nowhere",
  "erc.reportOpen": "Arrow without a counterpart",
  "erc.noConnectWired": "Terminal marked “not connected” but wired",
  "erc.slaveOrphan": "Contact without its coil",
  "erc.masterNoSlaves": "Coil without contacts",
  "erc.pinPotential": "Terminal wired to another potential than its name says",
  "erc.pinSignal": "Signals that do not belong together",
  "erc.pinClassName": "Terminal type and name disagree",
  "erc.markingMismatch": "Wire label and circuit function disagree",
  "erc.nColor": "Neutral conductor not light blue",
  "erc.phaseColor": "Phase conductor in a reserved colour",
  "erc.peOpen": "Protective earth not connected",
  "erc.motorOverload": "Motor without overload protection",
  "wire.colorUnknown": "Colour code Volt does not know",
  "wire.dangling": "Wire with a loose end",
  "wire.broken": "Wire to something that no longer exists",
  "wire.zero": "Wire without length on the sheet",
  "wire.gnyeMisuse": "Green-yellow used for something else than PE",
  "wire.peColor": "PE conductor not green-yellow",
  "pin.unconnected": "Terminal not connected",
  "ref.missing": "Component without a reference",
  "ref.duplicate": "Reference used twice",
  "label.overlap": "Labels that overlap",
  "lib.broken": "Source symbol no longer in the library",
  "lib.outdated": "Newer revision in the library",
  "lib.deprecated": "Component withdrawn from the library",
  "load.drop": "Voltage drop above the limit",
  "load.wire": "Wire carries more than its size allows",
  "load.fuse": "Protective device overloaded",
  "load.converter": "Converter overloaded",
  "load.fuseHeadroom": "Protective device close to its rating",
  "load.converterHeadroom": "Converter close to its rating",
};
