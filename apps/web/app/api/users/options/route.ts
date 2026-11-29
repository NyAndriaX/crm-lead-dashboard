import { prisma } from "@crm/db";
import { ApiError, handler, json, requirePermission } from "@/lib/api";
import { isOwnLeadsOnly } from "@/lib/leadScope";

export const dynamic = "force-dynamic";

// GET /api/users/options — noms des utilisateurs actifs, pour les filtres « par personne »
// (leads, pipeline, réponses, campagnes). Réservé aux rôles qui voient tous les leads
// (Administrateur, Manager, Lecteur) ; ni email ni autre donnée personnelle.
export const GET = handler(async () => {
  const s = await requirePermission("leads:read");
  if (isOwnLeadsOnly(s)) throw new ApiError(403, "Filtre par personne réservé aux rôles qui voient tous les leads", "forbidden");
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  });
  return json({ data: users });
});
