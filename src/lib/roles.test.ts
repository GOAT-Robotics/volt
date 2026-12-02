import { describe, expect, it } from "vitest";
import { rolesAllow } from "./roles";

describe("workspace role permissions", () => {
  it("lets Designers initiate review and signature workflows without Owner powers", () => {
    expect(rolesAllow(["DESIGNER"], "project.edit")).toBe(true);
    expect(rolesAllow(["DESIGNER"], "signature.request")).toBe(true);
    expect(rolesAllow(["DESIGNER"], "project.manage")).toBe(false);
    expect(rolesAllow(["DESIGNER"], "review.approve")).toBe(false);
    expect(rolesAllow(["DESIGNER"], "sign")).toBe(false);
  });

  it("keeps signature requests available to Owners and Admins", () => {
    expect(rolesAllow(["OWNER"], "signature.request")).toBe(true);
    expect(rolesAllow(["ADMIN"], "signature.request")).toBe(true);
    expect(rolesAllow(["REVIEWER"], "signature.request")).toBe(false);
  });
});

import { parseRoles as parseLegacy, ASSIGNABLE_ROLES } from "./roles";

describe("one Approver role", () => {
  it("reads the earlier Reviewer and Signatory roles as Approver", () => {
    expect(parseLegacy("REVIEWER")).toEqual(["APPROVER"]);
    expect(parseLegacy("SIGNATORY,VIEWER")).toEqual(["APPROVER", "VIEWER"]);
    expect(parseLegacy("APPROVER,SIGNATORY,REVIEWER")).toEqual(["APPROVER"]);
  });
  it("an Approver reviews, approves and signs", () => {
    for (const a of ["review.decide", "review.approve", "sign"] as const) expect(rolesAllow(["APPROVER"], a)).toBe(true);
  });
  it("only offers the merged role", () => {
    expect(ASSIGNABLE_ROLES).toContain("APPROVER");
    expect(ASSIGNABLE_ROLES).not.toContain("REVIEWER");
    expect(ASSIGNABLE_ROLES).not.toContain("SIGNATORY");
  });
});

import { CUSTOM_ALLOWED, isCustomRole, parseRoles as parse2, rolesAllow as allow2, setCustomRoleActions } from "./roles";

describe("custom roles", () => {
  it("keeps custom role tokens when parsing, drops junk", () => {
    expect(parse2("custom:clx123abc, designer, custom:BAD!, nonsense")).toEqual(["custom:clx123abc", "DESIGNER"]);
    expect(isCustomRole("custom:clx123abc")).toBe(true);
  });
  it("grants exactly the role's actions, never admin / project creation / library publishing", () => {
    setCustomRoleActions([{ id: "clx123abc", actions: "project.view,project.edit,workspace.admin,project.create,library.publish,library.view" }]);
    expect(allow2(["custom:clx123abc"], "project.edit")).toBe(true);
    expect(allow2(["custom:clx123abc"], "library.view")).toBe(true);
    expect(allow2(["custom:clx123abc"], "review.approve")).toBe(false);
    expect(allow2(["custom:clx123abc"], "workspace.admin")).toBe(false);
    expect(allow2(["custom:clx123abc"], "project.create")).toBe(false);
    expect(allow2(["custom:clx123abc"], "library.publish")).toBe(false);
    expect([...CUSTOM_ALLOWED]).not.toContain("workspace.admin");
  });
  it("a deleted or unknown custom role grants nothing", () => {
    setCustomRoleActions([]);
    expect(allow2(["custom:clx123abc"], "project.view")).toBe(false);
  });
});

import { ROLE_ACTIONS, ALL_ACTIONS, cleanRoleActions } from "./roles";

describe("granular permissions", () => {
  it("only the Admin role deletes projects, reads the audit log or administers", () => {
    for (const r of ["OWNER", "DESIGNER", "APPROVER", "VIEWER", "GUEST"] as const) {
      expect(rolesAllow([r], "project.delete")).toBe(false);
      expect(rolesAllow([r], "workspace.admin")).toBe(false);
      expect(rolesAllow([r], "audit.view")).toBe(false);
    }
    expect(ROLE_ACTIONS.ADMIN).toEqual(ALL_ACTIONS);
  });
  it("owners restrict and archive; designers do not", () => {
    expect(rolesAllow(["OWNER"], "project.share")).toBe(true);
    expect(rolesAllow(["OWNER"], "project.archive")).toBe(true);
    expect(rolesAllow(["DESIGNER"], "project.share")).toBe(false);
    expect(rolesAllow(["DESIGNER"], "project.archive")).toBe(false);
  });
  it("AI assistants follow the role: everyone reads, editors edit, guests neither", () => {
    expect(rolesAllow(["VIEWER"], "mcp.use")).toBe(true);
    expect(rolesAllow(["VIEWER"], "mcp.edit")).toBe(false);
    expect(rolesAllow(["DESIGNER"], "mcp.edit")).toBe(true);
    expect(rolesAllow(["GUEST"], "mcp.use")).toBe(false);
  });
  it("custom roles for members may hold anything but administration; partner roles stay limited", () => {
    setCustomRoleActions([
      { id: "clxinternal1", audience: "INTERNAL", actions: "project.view,project.delete,audit.view,workspace.admin" },
      { id: "clxexternal1", audience: "EXTERNAL", actions: "project.view,project.delete,mcp.use" },
    ]);
    expect(rolesAllow(["custom:clxinternal1"], "project.delete")).toBe(true);
    expect(rolesAllow(["custom:clxinternal1"], "audit.view")).toBe(true);
    expect(rolesAllow(["custom:clxinternal1"], "workspace.admin")).toBe(false);
    expect(rolesAllow(["custom:clxexternal1"], "project.delete")).toBe(false);
    expect(rolesAllow(["custom:clxexternal1"], "mcp.use")).toBe(true);
    expect(cleanRoleActions(["project.view", "workspace.admin", "nonsense"], "INTERNAL")).toEqual(["project.view"]);
    setCustomRoleActions([]);
  });
});
