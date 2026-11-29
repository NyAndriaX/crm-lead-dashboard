import { handler, json, requireSession, ApiError } from "@/lib/api";
import { can } from "@/lib/rbac";
import { getSequencesDashboard } from "@/lib/services/sequences";

export const dynamic = "force-dynamic";

export const GET = handler(async () => {
  // Les relances relèvent de sequences:manage (Administrateur, Manager), comme le reste du module.
  const s = await requireSession();
  if (!can(s.role, "sequences:manage")) {
    throw new ApiError(403, "Permission manquante : sequences:manage", "forbidden");
  }
  const data = await getSequencesDashboard();
  return json({ data });
});
