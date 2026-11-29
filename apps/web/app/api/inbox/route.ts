import { z } from "zod";
import { handler, json, parseQuery, requirePermission } from "@/lib/api";
import { inboxScope } from "@/lib/leadScope";
import { listInbox } from "@/lib/services/inbox";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  search: z.string().trim().max(200).optional(),
  leadId: z.string().trim().min(1).optional(),
  /** Filtre « par personne » : réponses des leads assignés à ce commercial. */
  assignedToId: z.string().trim().min(1).optional(),
  unreadOnly: z.enum(["true", "false"]).optional(),
  direction: z.enum(["inbound", "outbound"]).optional(),
  view: z.enum(["replies", "unmatched", "auto", "all"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = handler(async (req) => {
  const s = await requirePermission("inbox:read");
  const q = parseQuery(req, querySchema);
  const result = await listInbox({
    search: q.search,
    leadId: q.leadId,
    assignedToId: q.assignedToId,
    unreadOnly: q.unreadOnly === "true",
    direction: q.direction,
    view: q.view,
    page: q.page,
    pageSize: q.pageSize,
  }, inboxScope(s));
  return json(result);
});
