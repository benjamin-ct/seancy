import { useEffect, type ReactNode } from "react";
import { useAuth } from "./AuthContext.tsx";
import JellyfinImport from "./JellyfinImport.tsx";
import { syncIntegrations } from "../integrations/accountSync.ts";
import { usePendingIntegrations } from "../integrations/store.ts";
import { useLiveSyncRevision } from "../sync/liveSync.ts";

// Garde les serveurs reliés (Réglages › Intégrations) identiques sur tous les
// appareils du compte : à la connexion, à chaque changement fait ici, et quand
// un autre appareil en signale un. Un envoi qui échoue reste en attente
// jusqu'au prochain de ces moments, ou au bouton « Réessayer » de la page.
//
// Monté par App pour un compte connecté seulement, et téléchargé à ce moment-là.
export default function IntegrationsSync(): ReactNode {
  const { email } = useAuth();
  const revision = useLiveSyncRevision("integrations");
  const pending = usePendingIntegrations();

  useEffect(() => {
    void syncIntegrations();
  }, [email, revision]);

  useEffect(() => {
    if (pending.length > 0) {
      void syncIntegrations();
    }
  }, [pending]);

  return <JellyfinImport />;
}
