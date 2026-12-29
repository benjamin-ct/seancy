import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { JellyfinConnection } from "../integrations/connections.ts";
import type { ImportResult } from "../integrations/jellyfinImport.ts";
import type { IntegrationErrorKind } from "../integrations/request.ts";
import {
  getIntegrations,
  saveIntegration,
  useAccountSyncStatus,
  useIntegrations,
} from "../integrations/store.ts";
import { storageGet, storageRemove, storageSet } from "../../shared/lib/storage.ts";
import { useLibrary } from "./LibraryContext.tsx";

// Import des titres vus sur Jellyfin, au niveau de l'app : il continue quand on
// change de page. Deux façons de le lancer :
//  - à la main (Réglages › Intégrations) : toute la bibliothèque. Interrompu par
//    la fermeture de Seancy, il reprend à l'ouverture suivante ;
//  - tout seul, une fois ce premier import terminé : seulement ce qui a été vu
//    depuis, à l'ouverture, au retour sur Seancy, puis régulièrement.
// Pas de tâche planifiée côté Worker : il ne peut pas joindre un serveur du
// réseau local, et n'a pas à appeler les autres.

export type JellyfinImportState =
  | { step: "idle" }
  | { step: "reading" }
  | { step: "running"; done: number; total: number }
  | { step: "done"; result: ImportResult }
  | { step: "error"; error: IntegrationErrorKind };

interface JellyfinImportValue {
  state: JellyfinImportState;
  start: () => void;
  stop: () => void;
}

const JellyfinImportContext = createContext<JellyfinImportValue | null>(null);

// Serveur dont l'import complet a été demandé et n'est pas terminé (effacé à la
// déconnexion, voir core/lib/accountStorage.ts).
const UNFINISHED_KEY = "seancy.integrations.import.v1";
const LOCK_NAME = "seancy-jellyfin-import";
const CHECK_INTERVAL_MS = 5 * 60_000;
// Retour sur l'onglet : pas de nouvelle lecture juste après la précédente.
const MIN_GAP_MS = 60_000;
// Serveur éteint, ou appareil hors du réseau local : inutile d'insister.
const RETRY_AFTER_ERROR_MS = 30 * 60_000;

/** Un seul import à la fois, tous onglets confondus. `wait` : attendre son tour. */
async function withLock(wait: boolean, run: () => Promise<void>): Promise<void> {
  if (!navigator.locks) {
    return run();
  }
  await navigator.locks.request(LOCK_NAME, { ifAvailable: !wait }, async (lock) => {
    if (lock) {
      await run();
    }
  });
}

function isSameServer(a: JellyfinConnection | undefined, b: JellyfinConnection): boolean {
  return a?.url === b.url && a.token === b.token;
}

export function JellyfinImportProvider({ children }: { children: ReactNode }): ReactNode {
  const { jellyfin } = useIntegrations();
  const syncStatus = useAccountSyncStatus();
  const { accountLoaded, watched, watchlist, importWatched } = useLibrary();
  const [state, setState] = useState<JellyfinImportState>({ step: "idle" });
  const runningRef = useRef<AbortController | null>(null);
  const nextCheckRef = useRef(0);
  const libraryRef = useRef({ watched, watchlist, importWatched });
  useEffect(() => {
    libraryRef.current = { watched, watchlist, importWatched };
  }, [watched, watchlist, importWatched]);

  const run = useCallback(async (mode: "manual" | "resume" | "auto") => {
    const connection = getIntegrations().jellyfin;
    if (!connection) {
      return;
    }
    // Un import lancé à la main remplace celui qui tourne en arrière-plan.
    runningRef.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    runningRef.current = controller;
    const isCurrent = () => runningRef.current === controller;
    const show = (next: JellyfinImportState) => {
      if (mode !== "auto" && isCurrent()) {
        setState(next);
      }
    };
    if (mode === "manual") {
      storageSet(UNFINISHED_KEY, connection.serverId);
      show({ step: "reading" });
    }
    let failed = false;
    try {
      await withLock(mode === "manual", async () => {
        if (signal.aborted) {
          show({ step: "idle" });
          return;
        }
        show({ step: "reading" });
        const { importFromJellyfin } = await import("../integrations/jellyfinImport.ts");
        const { watched, watchlist } = libraryRef.current;
        const { result, until, retry } = await importFromJellyfin(connection, {
          since: mode === "auto" ? connection.importedUntil : null,
          library: { watched, watchlist },
          save: (titles) => {
            // Serveur retiré ou compte quitté entre-temps : plus rien n'est ajouté.
            if (isSameServer(getIntegrations().jellyfin, connection)) {
              libraryRef.current.importWatched(titles);
            }
          },
          onProgress: (done, total) => show({ step: "running", done, total }),
          signal,
        });
        const current = getIntegrations().jellyfin;
        if (!signal.aborted && current && isSameServer(current, connection)) {
          if (mode !== "auto") {
            storageRemove(UNFINISHED_KEY);
          }
          const isNewer = current.importedUntil === null || until > current.importedUntil;
          // Import automatique incomplet : la même période sera relue.
          if (isNewer && !(mode === "auto" && retry)) {
            saveIntegration("jellyfin", { ...current, importedUntil: until });
          }
        }
        // Arrêté avant le premier titre : rien à annoncer.
        const nothingDone = result.movies + result.series + result.failed === 0;
        show(signal.aborted && nothingDone ? { step: "idle" } : { step: "done", result });
      });
    } catch (err) {
      failed = true;
      // Chargé à la demande, comme l'import : la plupart des visiteurs n'ont pas de Jellyfin.
      const { errorKind } = await import("../integrations/request.ts");
      show({ step: "error", error: errorKind(err) });
    } finally {
      if (isCurrent()) {
        runningRef.current = null;
        nextCheckRef.current = Date.now() + (failed ? RETRY_AFTER_ERROR_MS : MIN_GAP_MS);
      }
    }
  }, []);

  const start = useCallback(() => void run("manual"), [run]);
  const stop = useCallback(() => {
    storageRemove(UNFINISHED_KEY);
    runningRef.current?.abort();
  }, []);

  // Serveur retiré, remplacé, ou compte quitté : l'import en cours s'arrête.
  const server = jellyfin ? `${jellyfin.url}|${jellyfin.token}` : null;
  useEffect(() => {
    nextCheckRef.current = 0;
    return () => {
      runningRef.current?.abort();
      runningRef.current = null;
      setState({ step: "idle" });
    };
  }, [server]);

  // La bibliothèque et les serveurs du compte d'abord : sans eux, on
  // importerait des titres déjà vus, ou depuis un serveur retiré ailleurs.
  const ready =
    server !== null && accountLoaded && (syncStatus === "synced" || syncStatus === "unavailable");

  useEffect(() => {
    if (!ready) {
      return;
    }
    function check() {
      const connection = getIntegrations().jellyfin;
      if (
        !connection ||
        document.visibilityState === "hidden" ||
        runningRef.current ||
        Date.now() < nextCheckRef.current
      ) {
        return;
      }
      if (storageGet(UNFINISHED_KEY) === connection.serverId) {
        void run("resume");
      } else if (connection.autoImport && connection.importedUntil !== null) {
        void run("auto");
      }
    }
    check();
    const timer = setInterval(check, CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [ready, server, run]);

  const value = useMemo(() => ({ state, start, stop }), [state, start, stop]);
  return <JellyfinImportContext.Provider value={value}>{children}</JellyfinImportContext.Provider>;
}

export function useJellyfinImport(): JellyfinImportValue {
  const ctx = useContext(JellyfinImportContext);
  if (!ctx) {
    throw new Error("useJellyfinImport doit être utilisé dans un JellyfinImportProvider");
  }
  return ctx;
}
