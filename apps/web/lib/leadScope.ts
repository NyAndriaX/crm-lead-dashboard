// Périmètre des données par rôle (RBAC, CRM-007).
// Un Commercial ne voit et ne traite que les leads qui lui sont assignés, ainsi que les réponses et
// les cartes du pipeline de ces leads. Les autres rôles voient tous les leads ; leurs droits
// d'écriture restent contrôlés par requirePermission().
import { Prisma, prisma, LEAD_NOT_DELETED } from "@crm/db";
import { ApiError } from "./api";
import type { AccessClaims } from "./auth";

type Who = Pick<AccessClaims, "role" | "sub">;

/** Le rôle est-il limité à ses propres leads ? */
export function isOwnLeadsOnly(s: Who): boolean {
  return s.role === "COMMERCIAL";
}

/** Filtre Prisma à ajouter à toute requête sur les leads. */
export function leadScope(s: Who): Prisma.LeadWhereInput {
  return isOwnLeadsOnly(s) ? { assignedToId: s.sub } : {};
}

/** Combine un filtre existant avec le périmètre de l'utilisateur. */
export function scopedLeadWhere(s: Who, where: Prisma.LeadWhereInput): Prisma.LeadWhereInput {
  return isOwnLeadsOnly(s) ? { AND: [where, leadScope(s)] } : where;
}

/** Filtre Prisma pour les messages de la boîte de réception (messages non rattachés exclus pour un Commercial). */
export function inboxScope(s: Who): Prisma.InboxMessageWhereInput {
  return isOwnLeadsOnly(s) ? { lead: { assignedToId: s.sub } } : {};
}

/** 404 si le lead n'est pas dans le périmètre (même réponse qu'un lead inexistant : rien n'est divulgué). */
export async function assertLeadVisible(s: Who, leadId: string): Promise<void> {
  if (!isOwnLeadsOnly(s)) return;
  const ok = await prisma.lead.findFirst({
    where: { id: leadId, assignedToId: s.sub, ...LEAD_NOT_DELETED },
    select: { id: true },
  });
  if (!ok) throw new ApiError(404, "Lead introuvable", "not_found");
}

/** 404 si le message n'appartient pas à un lead du périmètre. */
export async function assertInboxMessageVisible(s: Who, messageId: string): Promise<void> {
  if (!isOwnLeadsOnly(s)) return;
  const ok = await prisma.inboxMessage.findFirst({
    where: { id: messageId, lead: { assignedToId: s.sub } },
    select: { id: true },
  });
  if (!ok) throw new ApiError(404, "Message introuvable", "not_found");
}

/** Restreint une liste d'identifiants de leads à ceux du périmètre (actions groupées). */
export async function filterVisibleLeadIds(s: Who, ids: string[]): Promise<string[]> {
  if (!isOwnLeadsOnly(s) || ids.length === 0) return ids;
  const rows = await prisma.lead.findMany({
    where: { id: { in: ids }, assignedToId: s.sub },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}
