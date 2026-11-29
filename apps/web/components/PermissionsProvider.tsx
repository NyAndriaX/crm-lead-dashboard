"use client";

/**
 * Permissions de l'utilisateur connecté côté interface (même matrice que le serveur, lib/rbac.ts).
 * Sert uniquement à n'afficher que les actions autorisées : le contrôle réel reste fait par chaque
 * Route Handler (requirePermission + périmètre des leads).
 */
import { createContext, useContext, type ReactNode } from "react";
import Link from "next/link";
import { Button, Result } from "antd";
import { can as roleCan, type Permission } from "@/lib/rbac";

export type Role = "ADMIN" | "MANAGER" | "COMMERCIAL" | "LECTEUR";

const RoleContext = createContext<Role>("LECTEUR");

export function PermissionsProvider({ role, children }: { role: Role; children: ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function usePermissions() {
  const role = useContext(RoleContext);
  return {
    role,
    can: (p: Permission) => roleCan(role, p),
    /** Commercial : ne voit que les leads qui lui sont assignés. */
    ownLeadsOnly: role === "COMMERCIAL",
  };
}

/** Page entière réservée à une permission : message clair au lieu d'erreurs en cascade. */
export function RequirePermission({ perm, children }: { perm: Permission; children: ReactNode }) {
  const { can } = usePermissions();
  if (can(perm)) return <>{children}</>;
  return (
    <Result
      status="403"
      title="Accès réservé"
      subTitle="Votre rôle ne donne pas accès à cette page. Contactez un administrateur si vous en avez besoin."
      extra={<Link href="/dashboard"><Button type="primary">Retour au tableau de bord</Button></Link>}
    />
  );
}
