import { syncPipelineStageForStatus } from "@crm/db";

type Db = Parameters<typeof syncPipelineStageForStatus>[0];

/**
 * Premier contact par email (campagne ou séquence de relance) : même progression dans les deux cas.
 * Un lead encore « NOUVEAU » passe à « CONTACTE » et sa carte est placée dans la colonne « Contacté »
 * du pipeline : créée si le lead n'y figurait pas, déplacée s'il était resté dans « Nouveau »
 * (lead remis à zéro à la main). Un lead déjà plus avancé n'est jamais ramené en arrière ;
 * seule sa date de dernière action est mise à jour.
 */
export async function progressLeadAfterEmailSend(
  db: Db,
  lead: { id: string; status: string; pipelineStageId?: string | null },
): Promise<{ promoted: boolean; movedToPipeline: boolean }> {
  const promoted = lead.status === "NOUVEAU";
  await db.lead.update({
    where: { id: lead.id },
    data: { lastActionAt: new Date(), ...(promoted ? { status: "CONTACTE" as const } : {}) },
  });
  if (!promoted) return { promoted, movedToPipeline: false };
  const stageId = await syncPipelineStageForStatus(db, lead.id, "CONTACTE");
  return { promoted, movedToPipeline: stageId != null && stageId !== lead.pipelineStageId };
}
