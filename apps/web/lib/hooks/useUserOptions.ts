"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";

export type UserOption = { id: string; name: string; role: "ADMIN" | "MANAGER" | "COMMERCIAL" | "LECTEUR" };

/**
 * Noms des utilisateurs actifs pour les filtres « par personne » (GET /api/users/options).
 * `enabled` = le rôle voit tous les leads (Administrateur, Manager, Lecteur) ; sinon aucune requête.
 */
export function useUserOptions(enabled: boolean): UserOption[] {
  const [users, setUsers] = useState<UserOption[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api.get<{ data: UserOption[] }>("/users/options")
      .then((r) => { if (alive) setUsers(r.data.data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [enabled]);
  return users;
}

/** Personnes à qui un lead peut être assigné (même règle que l'import : Admin, Manager, Commercial). */
export const assignableUsers = (users: UserOption[]) => users.filter((u) => u.role !== "LECTEUR");
