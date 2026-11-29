import { handler, json, noContent, parseBody, requirePermission } from "@/lib/api";
import { can } from "@/lib/rbac";
import { assertLeadVisible } from "@/lib/leadScope";
import { audit, clientIp } from "@/lib/audit";
import { updateLeadSchema } from "@/lib/schemas/lead";
import { getLead, softDeleteLead, updateLead } from "@/lib/services/leads";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/leads/:id — fiche lead (PII déchiffrée).
export const GET = handler<Ctx>(async (_req, { params }) => {
  const s = await requirePermission("leads:read");
  const { id } = await params;
  await assertLeadVisible(s, id);
  return json(await getLead(id));
});

// PUT /api/leads/:id — édition.
export const PUT = handler<Ctx>(async (req, { params }) => {
  const s = await requirePermission("leads:write");
  const { id } = await params;
  await assertLeadVisible(s, id);
  const input = await parseBody(req, updateLeadSchema);
  if (!can(s.role, "leads:assign")) delete input.assignedToId;
  const lead = await updateLead(id, input, s.sub);
  await audit({ userId: s.sub, action: "lead.update", entityType: "lead", entityId: id, ip: clientIp(req), diff: input });
  return json(lead);
});

// DELETE /api/leads/:id — soft delete (restaurable via POST /api/leads/:id/restore).
export const DELETE = handler<Ctx>(async (req, { params }) => {
  const s = await requirePermission("leads:delete");
  const { id } = await params;
  await softDeleteLead(id, s.sub);
  await audit({ userId: s.sub, action: "lead.soft_delete", entityType: "lead", entityId: id, ip: clientIp(req) });
  return noContent();
});
