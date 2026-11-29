/**
 * POST /api/leads/enrich-bulk — enrichissement en masse (E-08).
 *
 * Traite UN lot (≤ 25 leads) par requête : l'UI découpe la sélection en
 * lots et enchaîne les appels pour piloter une barre de progression réelle
 * sans bloquer une seule requête HTTP trop longtemps.
 *
 * Body : { ids: string[], providers?: EnrichProvider[], final?: boolean,
 *          totalSelected?: number }
 *  - `final: true` (dernier lot) → crée une Notification "enrichissement terminé".
 * Chaque lead enrichi voit son score recalculé (E-07) : poids chargés une fois par lot.
 */
import { z } from "zod";
import { loadScoringWeights, prisma } from "@crm/db";
import { handler, json, parseBody, requirePermission } from "@/lib/api";
import { filterVisibleLeadIds } from "@/lib/leadScope";
import { audit, clientIp } from "@/lib/audit";
import { enrichLeadById } from "@/lib/services/enrichment";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(25),
  providers: z
    .array(z.enum(["email", "emailVerify", "company", "linkedin", "news", "social"]))
    .min(1)
    .optional(),
  final: z.boolean().optional(),
  totalSelected: z.number().int().positive().optional(),
});

export const POST = handler(async (req) => {
  const session = await requirePermission("leads:write");
  const input = await parseBody(req, bodySchema);
  input.ids = await filterVisibleLeadIds(session, input.ids);

  const results: { leadId: string; ok: boolean; ran?: string[]; score?: { before: number; after: number | null }; error?: string }[] = [];
  let succeeded = 0;
  let failed = 0;
  const weights = await loadScoringWeights(prisma);

  for (const id of input.ids) {
    try {
      const r = await enrichLeadById(id, input.providers, { userId: session.sub, weights });
      results.push({ leadId: id, ok: true, ran: r.ran, score: r.score });
      succeeded++;
    } catch (e) {
      results.push({ leadId: id, ok: false, error: e instanceof Error ? e.message : String(e) });
      failed++;
    }
  }

  if (input.final) {
    await prisma.notification.create({
      data: {
        userId: session.sub,
        type: "enrichment_done",
        title: "Enrichissement terminé",
        body: `${input.totalSelected ?? input.ids.length} lead(s) traité(s).`,
        link: "/leads",
      },
    });
    await audit({
      userId: session.sub,
      action: "lead.bulk.enrich",
      entityType: "Lead",
      ip: clientIp(req),
      diff: { totalSelected: input.totalSelected ?? input.ids.length } as object,
    });
  }

  return json({ data: { results, succeeded, failed } });
});
