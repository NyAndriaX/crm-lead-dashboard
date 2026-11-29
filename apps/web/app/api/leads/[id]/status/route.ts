import { handler, json, parseBody, requirePermission } from "@/lib/api";
import { assertLeadVisible } from "@/lib/leadScope";
import { audit, clientIp } from "@/lib/audit";
import { changeStatusSchema } from "@/lib/schemas/lead";
import { changeStatus } from "@/lib/services/leads";
import { emitWebhookEvent } from "@/lib/services/webhooks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/leads/:id/status — change le statut (transitions validées — CRM-014).
export const POST = handler<Ctx>(async (req, { params }) => {
  const s = await requirePermission("leads:write");
  const { id } = await params;
  await assertLeadVisible(s, id);
  const input = await parseBody(req, changeStatusSchema);
  const lead = await changeStatus(id, input, s.sub);
  await audit({ userId: s.sub, action: "lead.status_change", entityType: "lead", entityId: id, ip: clientIp(req), diff: input });
  // INT-01 : webhook leadStatusChanged
  void emitWebhookEvent("leadStatusChanged", { leadId: id, status: input.status });
  return json(lead);
});
