import { z } from "zod";
import { ApiError, handler, json, parseBody, requirePermission } from "@/lib/api";
import { assertInboxMessageVisible, assertLeadVisible } from "@/lib/leadScope";
import { assignInboxToLead, getInboxMessage, markInboxRead } from "@/lib/services/inbox";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  isRead: z.boolean().optional(),
  leadId: z.string().trim().min(1).nullable().optional(),
});

export const GET = handler<Ctx>(async (_req, { params }) => {
  const s = await requirePermission("inbox:read");
  const { id: rawId } = await params;
  const id = z.string().min(1).parse(rawId);
  await assertInboxMessageVisible(s, id);
  const msg = await getInboxMessage(id);
  if (!msg) throw new ApiError(404, "Message introuvable", "not_found");
  return json({ data: msg });
});

export const PATCH = handler<Ctx>(async (req, { params }) => {
  // Marquer lu / non lu et rattacher à un lead modifient l'état partagé de la boîte : inbox:reply
  // (un Lecteur consulte sans rien changer pour les autres).
  const s = await requirePermission("inbox:reply");
  const { id: rawId } = await params;
  const id = z.string().min(1).parse(rawId);
  await assertInboxMessageVisible(s, id);
  const input = await parseBody(req, patchSchema);
  if (input.leadId) await assertLeadVisible(s, input.leadId);
  if (input.isRead !== undefined) {
    await markInboxRead(id, input.isRead);
  }
  if (input.leadId !== undefined) {
    await assignInboxToLead(id, input.leadId);
  }
  const updated = await getInboxMessage(id);
  return json({ data: updated });
});
