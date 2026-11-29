/**
 * Service Inbox — lecture des messages entrants/sortants (R-01, R-03, R-07).
 *
 * Les champs `fromEnc` / `toEnc` sont stockés chiffrés AES-256-GCM. Ce service
 * déchiffre uniquement côté serveur, et n'expose JAMAIS le payload encrypté brut.
 */
import { prisma, Prisma } from "@crm/db";
import { decryptOrNull } from "@/lib/crypto";

/**
 * Vues de la boîte de réception :
 *  - "replies"   (défaut) : vraies réponses — rattachées à un lead ET non auto-reply.
 *  - "unmatched" : entrants non rattachés à un lead (à associer manuellement).
 *  - "auto"      : auto-replies (absence / OOO / accusés).
 *  - "all"       : tout (ancien comportement, aucun filtre).
 */
export type InboxView = "replies" | "unmatched" | "auto" | "all";

export type InboxFilter = {
  search?: string;
  leadId?: string;
  /** Réponses des leads assignés à ce commercial (filtre « par personne »). */
  assignedToId?: string;
  unreadOnly?: boolean;
  direction?: "inbound" | "outbound";
  view?: InboxView;
  page?: number;
  pageSize?: number;
};

export type InboxItem = {
  id: string;
  leadId: string | null;
  lead: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    company: string | null;
    status: string;
  } | null;
  messageId: string;
  inReplyTo: string | null;
  direction: "inbound" | "outbound";
  from: string;
  to: string;
  subject: string | null;
  preview: string | null;
  category: string | null;
  isAutoReply: boolean;
  /** Brouillon de réponse IA à valider (pas encore envoyé). */
  isDraft: boolean;
  isRead: boolean;
  receivedAt: Date;
};

export type InboxThreadItem = InboxItem & {
  bodyText: string | null;
  bodyHtml: string | null;
};

function makePreview(item: { bodyText: string | null; bodyHtml: string | null }, maxLen = 160): string | null {
  if (item.bodyText) {
    const trimmed = item.bodyText.replace(/\s+/g, " ").trim();
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed || null;
  }
  if (item.bodyHtml) {
    const text = item.bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text || null;
  }
  return null;
}

function mapItem(row: {
  id: string;
  leadId: string | null;
  lead: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    company: string | null;
    status: string;
  } | null;
  messageId: string;
  inReplyTo: string | null;
  direction: string;
  fromEnc: Uint8Array;
  toEnc: Uint8Array;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  category: string | null;
  isAutoReply: boolean;
  isDraft?: boolean;
  isRead: boolean;
  receivedAt: Date;
}): InboxItem {
  return {
    id: row.id,
    leadId: row.leadId,
    lead: row.lead,
    messageId: row.messageId,
    inReplyTo: row.inReplyTo,
    direction: row.direction === "outbound" ? "outbound" : "inbound",
    from: decryptOrNull(row.fromEnc) ?? "",
    to: decryptOrNull(row.toEnc) ?? "",
    subject: row.subject,
    preview: makePreview({ bodyText: row.bodyText, bodyHtml: row.bodyHtml }),
    category: row.category,
    isAutoReply: row.isAutoReply,
    isDraft: row.isDraft ?? false,
    isRead: row.isRead,
    receivedAt: row.receivedAt,
  };
}

export async function listInbox(filter: InboxFilter, scope: Prisma.InboxMessageWhereInput = {}): Promise<{
  data: InboxItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 25));

  const where: Prisma.InboxMessageWhereInput = { AND: [scope] };
  where.direction = filter.direction ?? "inbound";

  if (filter.leadId) {
    // Contexte lead explicite (fil d'un lead) : on ne restreint pas par "vue".
    where.leadId = filter.leadId;
  } else {
    const view: InboxView = filter.view ?? "replies";
    if (view === "replies") {
      where.leadId = { not: null };
      where.isAutoReply = false;
    } else if (view === "unmatched") {
      where.leadId = null;
    } else if (view === "auto") {
      where.isAutoReply = true;
    }
    // "all" → aucun filtre supplémentaire.
  }

  // Les brouillons IA ne sont pas des messages envoyés : visibles seulement dans la conversation.
  where.isDraft = false;
  if (filter.assignedToId) where.lead = { assignedToId: filter.assignedToId };
  if (filter.unreadOnly) where.isRead = false;
  if (filter.search) {
    const search = filter.search.trim();
    if (search) {
      where.OR = [
        { subject: { contains: search } },
        { bodyText: { contains: search } },
      ];
    }
  }

  const [rows, total] = await Promise.all([
    prisma.inboxMessage.findMany({
      where,
      include: {
        lead: {
          select: { id: true, firstName: true, lastName: true, company: true, status: true },
        },
      },
      orderBy: { receivedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.inboxMessage.count({ where }),
  ]);

  return {
    data: rows.map(mapItem),
    total,
    page,
    pageSize,
  };
}

export async function getInboxMessage(id: string): Promise<InboxThreadItem | null> {
  const row = await prisma.inboxMessage.findUnique({
    where: { id },
    include: {
      lead: {
        select: { id: true, firstName: true, lastName: true, company: true, status: true },
      },
    },
  });
  if (!row) return null;
  return {
    ...mapItem(row),
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
  };
}

export async function getLeadThread(leadId: string): Promise<InboxThreadItem[]> {
  const rows = await prisma.inboxMessage.findMany({
    where: { leadId },
    include: {
      lead: {
        select: { id: true, firstName: true, lastName: true, company: true, status: true },
      },
    },
    orderBy: { receivedAt: "asc" },
  });
  return rows.map((r) => ({
    ...mapItem(r),
    bodyText: r.bodyText,
    bodyHtml: r.bodyHtml,
  }));
}

export async function markInboxRead(id: string, isRead: boolean): Promise<void> {
  await prisma.inboxMessage.update({ where: { id }, data: { isRead } });
}

export async function assignInboxToLead(id: string, leadId: string | null): Promise<void> {
  await prisma.inboxMessage.update({ where: { id }, data: { leadId } });
}

export async function countUnreadInbox(): Promise<number> {
  // Aligné sur la vue "replies" : ne compte que les vraies réponses non lues
  // (rattachées à un lead, hors auto-replies) — pas toute la boîte mail.
  return prisma.inboxMessage.count({
    where: { direction: "inbound", isRead: false, leadId: { not: null }, isAutoReply: false },
  });
}
