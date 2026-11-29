import { test } from "node:test";
import assert from "node:assert/strict";
import { can } from "../lib/rbac";
import { inboxScope, isOwnLeadsOnly, leadScope, scopedLeadWhere } from "../lib/leadScope";

const commercial = { role: "COMMERCIAL" as const, sub: "u-com" };
const lecteur = { role: "LECTEUR" as const, sub: "u-lec" };
const manager = { role: "MANAGER" as const, sub: "u-man" };

test("un Commercial ne voit que ses leads assignés (liste, réponses)", () => {
  assert.equal(isOwnLeadsOnly(commercial), true);
  assert.deepEqual(leadScope(commercial), { assignedToId: "u-com" });
  assert.deepEqual(scopedLeadWhere(commercial, { status: "NOUVEAU" }), { AND: [{ status: "NOUVEAU" }, { assignedToId: "u-com" }] });
  assert.deepEqual(inboxScope(commercial), { lead: { assignedToId: "u-com" } });
});

test("Lecteur et Manager voient tous les leads", () => {
  for (const who of [lecteur, manager]) {
    assert.equal(isOwnLeadsOnly(who), false);
    assert.deepEqual(leadScope(who), {});
    assert.deepEqual(scopedLeadWhere(who, { status: "NOUVEAU" }), { status: "NOUVEAU" });
    assert.deepEqual(inboxScope(who), {});
  }
});

test("Lecteur : consultation seule (aucune prospection, import, création ni modification)", () => {
  for (const p of ["leads:read", "campaigns:read", "inbox:read", "analytics:read"] as const) assert.equal(can("LECTEUR", p), true, p);
  for (const p of ["leads:write", "import:run", "campaigns:write", "campaigns:send", "sequences:manage", "inbox:reply", "pipeline:manage"] as const) {
    assert.equal(can("LECTEUR", p), false, p);
  }
});

test("Commercial : ses leads, réponses et pipeline ; ni relances, ni import, ni assignation", () => {
  for (const p of ["leads:read", "leads:write", "inbox:reply", "pipeline:manage", "campaigns:read"] as const) assert.equal(can("COMMERCIAL", p), true, p);
  for (const p of ["sequences:manage", "import:run", "leads:assign", "leads:delete", "campaigns:write", "campaigns:send"] as const) {
    assert.equal(can("COMMERCIAL", p), false, p);
  }
});
