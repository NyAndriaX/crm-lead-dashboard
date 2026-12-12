/**
 * Job `imap-sync` — collecte des réponses entrantes (R-01 / R-02).
 *
 * - Se connecte à chaque ImapConfig actif via imapflow.
 * - Récupère les messages reçus depuis lastSyncAt (ou les 7 derniers jours au premier passage).
 * - Parse le MIME via mailparser.
 * - Détection auto-reply (Auto-Submitted / X-Autoreply / Precedence / Subject heuristics).
 * - Matching lead :
 *     1. In-Reply-To / References → InboxMessage outbound préalable
 *     2. Sender emailHash → Lead.emailHash
 *     3. sinon orphan (leadId null, à associer manuellement)
 * - Chaîne R-06 à la réception (si lead matché, non auto-reply, non blacklisté) :
 *     - Lead.status → EN_DISCUSSION (si statut antérieur de prospection)
 *     - Lead.lastReplyAt = now
 *     - EmailEvent REPLIED
 *     - SequenceLead.status active → "stopped" (stoppedReason="reply")
 *     - LeadHistory ("reply_received")
 * - M-11 : les rapports de non-remise (DSN : multipart/report, MAILER-DAEMON, codes 5.x.x / 4.x.x)
 *   sont détectés AVANT tout traitement de réponse (`dsn.ts`) et appliqués par `bounce.ts`
 *   (événement BOUNCE, HARD/SOFT_BOUNCE, liste noire + arrêt des séquences si rejet définitif).
 *   Ils ne sont ni catégorisés ni enregistrés comme réponses.
 * - M-13 : une réponse rattachée par threading à un email de campagne porte `campaignId` et la
 *   variante A/B (ou `sequenceId` pour une relance), pour le comparatif des variantes.
 */
import * as crypto from "node:crypto";
import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import { prisma, syncPipelineStageForStatus } from "@crm/db";
import type { WorkerJobContext } from "@crm/queue";
import { categorizeReply, type ReplyCategory } from "./replyCategorizer";
import { maybeAutoRespond } from "./autoResponder";
import { detectDsn, parseCrmMessageId } from "./dsn";
import { applyBounce } from "./bounce";

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const TAG_LEN = 16;

function getEncKey(): Buffer {
  const hex = process.env.PII_ENCRYPTION_KEY;
  if (!hex) throw new Error("PII_ENCRYPTION_KEY manquant");
  const key = Buffer.from(hex, "hex");
  if (key.length !== 32) throw new Error("PII_ENCRYPTION_KEY doit faire 32 bytes");
  return key;
}
function getHmacSecret(): string {
  const s = process.env.EMAIL_HASH_SECRET;
  if (!s) throw new Error("EMAIL_HASH_SECRET manquant");
  return s;
}
function encrypt(plaintext: string): Buffer {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, getEncKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]);
}
function decrypt(payload: Buffer): string {
  const iv = payload.subarray(0, IV_LEN);
  const tag = payload.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = payload.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, getEncKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
function emailHash(email: string): string {
  return crypto.createHmac("sha256", getHmacSecret()).update(email.trim().toLowerCase()).digest("hex");
}

type ImapRow = {
  id: string;
  label: string;
  host: string;
  port: number;
  loginEnc: Buffer;
  passwordEnc: Buffer;
  lastSyncAt: Date | null;
};

function normalizeMessageId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw.trim().replace(/^<|>$/g, "");
}

function extractRefIds(parsed: ParsedMail): string[] {
  const ids: string[] = [];
  const inReplyTo = parsed.inReplyTo;
  if (typeof inReplyTo === "string") {
    const id = normalizeMessageId(inReplyTo);
    if (id) ids.push(id);
  }
  const references = parsed.references;
  if (Array.isArray(references)) {
    for (const r of references) {
      const id = normalizeMessageId(r);
      if (id) ids.push(id);
    }
  } else if (typeof references === "string") {
    references.split(/\s+/).forEach((r) => {
      const id = normalizeMessageId(r);
      if (id) ids.push(id);
    });
  }
  return Array.from(new Set(ids));
}

function isAutoReply(parsed: ParsedMail): boolean {
  const headers = parsed.headers;
  const autoSubmitted = (headers.get("auto-submitted") as string | undefined)?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = (headers.get("precedence") as string | undefined)?.toLowerCase();
  if (precedence === "bulk" || precedence === "auto_reply" || precedence === "list") {
    if (precedence === "auto_reply") return true;
  }
  if (headers.has("x-autoreply") || headers.has("x-auto-response-suppress")) return true;
  const subject = (parsed.subject ?? "").toLowerCase();
  if (/^(auto[- ]?reply|out[- ]of[- ]office|absent|absence|vacation|on vacation|congés)/i.test(subject)) {
    return true;
  }
  return false;
}

function senderEmail(parsed: ParsedMail): string | null {
  const from = parsed.from;
  if (!from) return null;
  const value = from.value?.[0];
  if (!value?.address) return null;
  return value.address.trim().toLowerCase();
}

function senderRaw(parsed: ParsedMail): string {
  const from = parsed.from;
  return from?.text ?? "";
}

function recipientRaw(parsed: ParsedMail): string {
  const to = parsed.to;
  if (!to) return "";
  if (Array.isArray(to)) return to.map((t) => t.text).join(", ");
  return to.text ?? "";
}

const STATUS_TO_DISCUSSION: ReadonlySet<string> = new Set([
  "NOUVEAU",
  "CONTACTE",
  "QUALIFIE",
]);

async function matchLeadId(parsed: ParsedMail): Promise<string | null> {
  // 1. Threading par Message-ID / In-Reply-To / References
  const refIds = extractRefIds(parsed);
  if (refIds.length > 0) {
    const prior = await prisma.inboxMessage.findFirst({
      where: { messageId: { in: refIds }, leadId: { not: null } },
      select: { leadId: true },
    });
    if (prior?.leadId) return prior.leadId;
  }
  // 2. Adresse expéditeur → emailHash
  const addr = senderEmail(parsed);
  if (addr) {
    const lead = await prisma.lead.findFirst({
      where: { emailHash: emailHash(addr), deletedAt: null },
      select: { id: true },
    });
    if (lead) return lead.id;
  }
  return null;
}

/** M-13 : envoi d'origine d'une réponse (campagne + variante A/B, ou séquence) d'après le threading. */
async function replyOrigin(refIds: string[], leadId: string): Promise<{ campaignId: string | null; sequenceId: string | null; variant: string | null }> {
  for (const id of refIds) {
    const ref = parseCrmMessageId(id);
    if (!ref || ref.leadId !== leadId) continue;
    if (ref.kind === "sequence") return { campaignId: null, sequenceId: ref.sequenceId, variant: null };
    const c = await prisma.campaign.findUnique({ where: { id: ref.campaignId }, select: { id: true } });
    if (c) return { campaignId: c.id, sequenceId: null, variant: ref.variant };
  }
  return { campaignId: null, sequenceId: null, variant: null };
}

const CATEGORY_LABEL: Record<ReplyCategory, string> = {
  interesse: "Intéressé",
  pas_interesse: "Pas intéressé",
  hors_sujet: "Hors sujet",
  rappel: "Demande de rappel",
  auto_reply: "Auto-reply",
};

async function notifyLeadAssignee(args: {
  leadId: string;
  category: ReplyCategory;
  fromAddress: string | null;
  subject: string | null;
}): Promise<void> {
  const lead = await prisma.lead.findUnique({
    where: { id: args.leadId },
    select: { assignedToId: true, firstName: true, lastName: true, company: true },
  });
  if (!lead?.assignedToId) return;
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(" ") || lead.company || "Un lead";
  await prisma.notification.create({
    data: {
      userId: lead.assignedToId,
      type: "reply_received",
      title: `Nouvelle réponse — ${CATEGORY_LABEL[args.category]}`,
      body: `${name}${args.subject ? ` : "${args.subject.slice(0, 80)}"` : ""}`,
      link: `/leads/${args.leadId}`,
    },
  });
}

async function onReplyReceived(args: {
  leadId: string;
  fromAddress: string | null;
  subject: string | null;
  receivedAt: Date;
  isAutoReply: boolean;
  category: ReplyCategory;
  inboundMessageId: string | null;
  refIds: string[];
}): Promise<void> {
  if (args.isAutoReply) {
    // R-08 : on n'arrête pas les séquences et on ne change pas le statut.
    await prisma.leadHistory.create({
      data: {
        leadId: args.leadId,
        type: "auto_reply_received",
        payload: { from: args.fromAddress ?? null, subject: args.subject ?? null } as object,
      },
    });
    return;
  }

  const lead = await prisma.lead.findUnique({
    where: { id: args.leadId },
    select: { status: true },
  });
  const promoteStatus = lead && STATUS_TO_DISCUSSION.has(lead.status);

  await prisma.lead.update({
    where: { id: args.leadId },
    data: {
      lastReplyAt: args.receivedAt,
      lastActionAt: args.receivedAt,
      ...(promoteStatus ? { status: "EN_DISCUSSION" as const } : {}),
    },
  });
  // La carte du pipeline suit le statut (sinon : « En discussion » côté statut, « Contacté » dans le Kanban).
  if (promoteStatus) await syncPipelineStageForStatus(prisma, args.leadId, "EN_DISCUSSION");

  const origin = await replyOrigin(args.refIds, args.leadId);
  await prisma.emailEvent.create({
    data: {
      leadId: args.leadId,
      campaignId: origin.campaignId,
      sequenceId: origin.sequenceId,
      eventType: "REPLIED",
      occurredAt: args.receivedAt,
      meta: { subject: args.subject ?? null, category: args.category, variant: origin.variant } as object,
    },
  });

  await prisma.sequenceLead.updateMany({
    where: { leadId: args.leadId, status: "active" },
    data: { status: "stopped", stoppedReason: "reply" },
  });

  await prisma.leadHistory.create({
    data: {
      leadId: args.leadId,
      type: "reply_received",
      payload: {
        from: args.fromAddress ?? null,
        subject: args.subject ?? null,
        category: args.category,
        statusChanged: Boolean(promoteStatus),
      } as object,
    },
  });

  // R-05 : notifie le commercial assigné (best-effort).
  try {
    await notifyLeadAssignee({
      leadId: args.leadId,
      category: args.category,
      fromAddress: args.fromAddress,
      subject: args.subject,
    });
  } catch (e) {
    console.warn(`[imap-sync] notif assignée KO leadId=${args.leadId}:`, e instanceof Error ? e.message : e);
  }

  // A4 (F7) : agent IA d'auto-réponse (off/draft/auto selon AUTO_RESPONDER_MODE).
  try {
    const r = await maybeAutoRespond({
      leadId: args.leadId,
      category: args.category,
      inboundSubject: args.subject,
      inboundMessageId: args.inboundMessageId,
    });
    if (r.acted) {
      console.log(`[imap-sync] auto-responder (${r.mode}) leadId=${args.leadId} cat=${args.category}`);
    }
  } catch (e) {
    console.warn(`[imap-sync] auto-responder KO leadId=${args.leadId}:`, e instanceof Error ? e.message : e);
  }
}

export async function ingestParsedMessage(parsed: ParsedMail, rawSource?: Buffer): Promise<{
  saved: boolean;
  leadMatched: boolean;
  bounce?: "hard" | "soft" | "ignored";
}> {
  const messageId = normalizeMessageId(parsed.messageId ?? null);

  // M-11 : un rapport de non-remise n'est jamais traité comme une réponse.
  const dsn = detectDsn(parsed, rawSource);
  if (dsn) {
    const outcome = await applyBounce(dsn, {
      dsnMessageId: messageId,
      receivedAt: parsed.date ?? new Date(),
      hashEmail: emailHash,
    });
    if (outcome.applied) {
      console.log(
        `[imap-sync] bounce ${outcome.bounceType}${outcome.escalated ? " (escalade)" : ""} leadId=${outcome.leadId} status=${dsn.status ?? "-"} blacklisted=${outcome.blacklisted} sequencesStopped=${outcome.sequencesStopped}`,
      );
      return { saved: false, leadMatched: true, bounce: outcome.bounceType };
    }
    if (outcome.reason === "no_lead") console.log(`[imap-sync] DSN sans lead correspondant (status=${dsn.status ?? "-"}) — ignoré`);
    return { saved: false, leadMatched: false, bounce: "ignored" };
  }

  if (!messageId) return { saved: false, leadMatched: false };

  // Idempotence : si on a déjà ce Message-ID en base, on saute.
  const existing = await prisma.inboxMessage.findFirst({
    where: { messageId, direction: "inbound" },
    select: { id: true },
  });
  if (existing) return { saved: false, leadMatched: false };

  const fromAddress = senderEmail(parsed);
  const fromText = senderRaw(parsed) || fromAddress || "(inconnu)";
  const toText = recipientRaw(parsed) || "(inconnu)";
  const subject = parsed.subject ?? null;
  const bodyText = parsed.text ?? null;
  const bodyHtml = typeof parsed.html === "string" ? parsed.html : null;
  const receivedAt = parsed.date ?? new Date();
  const auto = isAutoReply(parsed);
  const leadId = await matchLeadId(parsed);
  const refIds = extractRefIds(parsed);
  const inReplyTo = refIds[0] ?? null;

  // R-04 : catégorisation IA ou heuristique (avant l'écriture pour persister la catégorie).
  const { category, source: catSource } = await categorizeReply({
    subject, bodyText, bodyHtml, isAutoReply: auto,
  });

  await prisma.inboxMessage.create({
    data: {
      leadId,
      messageId,
      inReplyTo,
      direction: "inbound",
      fromEnc: encrypt(fromText),
      toEnc: encrypt(toText),
      subject,
      bodyText,
      bodyHtml,
      category,
      isAutoReply: auto,
      receivedAt,
    },
  });

  if (leadId) {
    await onReplyReceived({
      leadId,
      fromAddress,
      subject,
      receivedAt,
      isAutoReply: auto,
      category,
      inboundMessageId: messageId,
      refIds,
    });
  }

  void catSource; // info uniquement (loggable si besoin)

  return { saved: true, leadMatched: Boolean(leadId) };
}

/** Concurrence du traitement des réponses (analyse IA comprise). `IMAP_INGEST_CONCURRENCY`, 1 à 6, défaut 3. */
export function ingestConcurrency(): number {
  const n = Number(process.env.IMAP_INGEST_CONCURRENCY ?? 3);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.trunc(n))) : 3;
}

/** Exécute `fn` sur chaque élément, `limit` à la fois (l'ordre de fin n'est pas garanti). */
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * UID déjà traités, par compte et par UIDVALIDITY (en mémoire, bornés). Évite de retélécharger à chaque passage
 * les messages du jour déjà vus, y compris ceux qui n'aboutissent pas à une ligne en base (rapports de non-remise…).
 * Après un redémarrage du process, un seul passage les revérifie (en-têtes seuls).
 */
const SEEN_MAX = 5000;
const seenByAccount = new Map<string, Set<number>>();
export function seenUidsFor(accountId: string, uidValidity: string): Set<number> {
  const key = `${accountId}:${uidValidity}`;
  let set = seenByAccount.get(key);
  if (!set) {
    set = new Set();
    seenByAccount.set(key, set);
  }
  if (set.size > SEEN_MAX) {
    for (const u of [...set].sort((a, b) => a - b).slice(0, set.size - SEEN_MAX)) set.delete(u);
  }
  return set;
}

/**
 * À partir des en-têtes (UID + Message-ID), sépare les messages déjà enregistrés en base (`known`, jamais
 * retéléchargés) de ceux à télécharger (`toFetch`). Les doublons de Message-ID dans un même lot sont ignorés.
 */
async function selectNewMessages(
  heads: { uid: number; messageId: string | null }[],
): Promise<{ toFetch: number[]; known: number[] }> {
  const ids = [...new Set(heads.map((h) => h.messageId).filter((m): m is string => Boolean(m)))];
  const inDb = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await prisma.inboxMessage.findMany({
      where: { messageId: { in: ids.slice(i, i + 500) }, direction: "inbound" },
      select: { messageId: true },
    });
    for (const r of rows) if (r.messageId) inDb.add(r.messageId);
  }
  const toFetch: number[] = [];
  const known: number[] = [];
  const queued = new Set<string>();
  for (const h of heads) {
    if (h.messageId && inDb.has(h.messageId)) known.push(h.uid);
    else if (h.messageId && queued.has(h.messageId)) known.push(h.uid); // doublon du lot
    else {
      if (h.messageId) queued.add(h.messageId);
      toFetch.push(h.uid);
    }
  }
  return { toFetch, known };
}

async function syncOneAccount(row: ImapRow): Promise<{
  account: string;
  fetched: number;
  saved: number;
  matched: number;
  bounces: number;
  error?: string;
}> {
  const login = decrypt(Buffer.from(row.loginEnc));
  const pass = decrypt(Buffer.from(row.passwordEnc));
  const since = row.lastSyncAt ?? new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const client = new ImapFlow({
    host: row.host,
    port: row.port,
    secure: row.port === 993,
    auth: { user: login, pass },
    logger: false,
    tls: { rejectUnauthorized: false },
  });

  // Prevent unhandled 'error' EventEmitter events from crashing the worker process.
  // Errors are already caught by the try/catch below via the thrown Promise rejection.
  client.on("error", (err: Error) => {
    console.error(`[imap-sync] account=${row.label} socket error:`, err.message ?? err);
  });

  let fetched = 0;
  let saved = 0;
  let matched = 0;
  let bounces = 0;
  const startedAt = new Date();

  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    // Contenu complet des seuls messages encore inconnus (voir `selectNewMessages`).
    const batch: { uid: number; source: Buffer }[] = [];
    let seen: Set<number> = new Set();
    try {
      // UID plutôt que numéros de séquence : stables d'un passage à l'autre.
      const search = await client.search({ since }, { uid: true });
      const uids = Array.isArray(search) ? search : [];
      if (uids.length > 0) {
        const validity = String(client.mailbox ? client.mailbox.uidValidity : "");
        seen = seenUidsFor(row.id, validity);
        const candidates = uids.filter((u) => !seen.has(u));
        if (candidates.length > 0) {
          // 1. En-têtes seuls (Message-ID) : très léger, même pour une journée chargée.
          const heads: { uid: number; messageId: string | null }[] = [];
          for await (const m of client.fetch(candidates, { uid: true, envelope: true }, { uid: true }) as AsyncIterable<FetchMessageObject>) {
            heads.push({ uid: m.uid, messageId: normalizeMessageId(m.envelope?.messageId ?? null) });
          }
          // 2. Seuls les messages absents de la base sont téléchargés en entier.
          const { toFetch, known } = await selectNewMessages(heads);
          for (const u of known) seen.add(u);
          if (toFetch.length > 0) {
            for await (const msg of client.fetch(toFetch, { uid: true, source: true }, { uid: true }) as AsyncIterable<FetchMessageObject>) {
              if (msg.source) batch.push({ uid: msg.uid, source: msg.source });
            }
          }
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();

    // Traitement hors verrou et connexion fermée : l'analyse IA d'une réponse dure plusieurs secondes.
    fetched = batch.length;
    await runPool(batch, ingestConcurrency(), async (msg) => {
      try {
        const parsed = await simpleParser(msg.source);
        const r = await ingestParsedMessage(parsed, msg.source);
        if (r.saved) saved++;
        if (r.leadMatched) matched++;
        if (r.bounce === "hard" || r.bounce === "soft") bounces++;
        seen.add(msg.uid); // traité : inutile de le retélécharger aux passages suivants
      } catch (e) {
        console.error(`[imap-sync] parse error account=${row.label} uid=${msg.uid}:`, e instanceof Error ? e.message : e);
      }
    });
    await prisma.imapConfig.update({
      where: { id: row.id },
      data: { lastSyncAt: startedAt },
    });
    return { account: row.label, fetched, saved, matched, bounces };
  } catch (e) {
    try { await client.close(); } catch { /* ignore */ }
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[imap-sync] account=${row.label} error:`, msg);
    return { account: row.label, fetched, saved, matched, bounces, error: msg };
  }
}

export async function runImapSync(_ctx: WorkerJobContext): Promise<unknown> {
  const accounts = await prisma.imapConfig.findMany({
    where: { isActive: true },
    select: {
      id: true,
      label: true,
      host: true,
      port: true,
      loginEnc: true,
      passwordEnc: true,
      lastSyncAt: true,
    },
  });

  console.log(`[imap-sync] start activeAccounts=${accounts.length}`);
  if (accounts.length === 0) {
    console.log("[imap-sync] no active IMAP accounts");
    return { ok: true, accounts: 0, results: [] };
  }

  const results: Awaited<ReturnType<typeof syncOneAccount>>[] = [];
  for (const acc of accounts) {
    results.push(
      await syncOneAccount({
        ...acc,
        loginEnc: Buffer.from(acc.loginEnc),
        passwordEnc: Buffer.from(acc.passwordEnc),
      }),
    );
  }

  const totals = {
    fetched: results.reduce((a, b) => a + b.fetched, 0),
    saved: results.reduce((a, b) => a + b.saved, 0),
    matched: results.reduce((a, b) => a + b.matched, 0),
    bounces: results.reduce((a, b) => a + b.bounces, 0),
    errors: results.filter((r) => r.error).length,
  };

  console.log(
    `[imap-sync] done accounts=${accounts.length} fetched=${totals.fetched} saved=${totals.saved} matched=${totals.matched} bounces=${totals.bounces} errors=${totals.errors}`,
  );

  return {
    ok: true,
    accounts: accounts.length,
    totals,
    results,
  };
}
