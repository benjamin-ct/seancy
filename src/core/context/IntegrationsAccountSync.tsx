import { useEffect, type ReactNode } from "react";
import { useAuth } from "./AuthContext.tsx";
import { syncIntegrations } from "../integrations/accountSync.ts";
import { usePendingIntegrations } from "../integrations/store.ts";
import { useLiveSyncRevision } from "../sync/liveSync.ts";

// Garde les serveurs reliés (Réglages › Intégrations) identiques sur tous les
// appareils du compte : à la connexion, à chaque changement fait ici, et quand
// un autre appareil en signale un. Un envoi qui échoue reste en attente
// jusqu'au prochain de ces moments, ou au bouton « Réessayer » de la page.
export function IntegrationsAccountSync({ children }: { children: ReactNode }): ReactNode {
  const { status, email } = useAuth();
  const revision = useLiveSyncRevision("integrations");
  const pending = usePendingIntegrations();
  const signedIn = status === "authenticated";

  useEffect(() => {
    if (signedIn) {
      void syncIntegrations();
    }
  }, [signedIn, email, revision]);

  useEffect(() => {
    if (signedIn && pending.length > 0) {
      void syncIntegrations();
    }
  }, [signedIn, pending]);

  return children;
}
