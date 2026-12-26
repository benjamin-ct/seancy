// Serveurs personnels reliés (Réglages › Intégrations). Gardés uniquement sur
// cet appareil, jamais envoyés à Seancy, et effacés à la déconnexion (voir
// core/lib/accountStorage.ts).
import { useSyncExternalStore } from "react";
import { storageGetJSON, storageRemove, storageSetJSON } from "../../shared/lib/storage.ts";
import type { ArrConnection } from "./arr.ts";
import type { JellyfinConnection } from "./jellyfin.ts";

const INTEGRATIONS_STORAGE_KEY = "seancy.integrations.v1";

export interface Integrations {
  jellyfin?: JellyfinConnection;
  radarr?: ArrConnection;
  sonarr?: ArrConnection;
}

function load(): Integrations {
  const stored = storageGetJSON<unknown>(INTEGRATIONS_STORAGE_KEY, {});
  return stored && typeof stored === "object" ? (stored as Integrations) : {};
}

let current: Integrations | null = null;
const listeners = new Set<() => void>();

function getSnapshot(): Integrations {
  current ??= load();
  return current;
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

// Changement fait dans un autre onglet.
function onStorage(event: StorageEvent): void {
  if (event.key === INTEGRATIONS_STORAGE_KEY || event.key === null) {
    current = null;
    notify();
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("storage", onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useIntegrations(): Integrations {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** `undefined` retire le serveur. */
export function saveIntegration<K extends keyof Integrations>(
  name: K,
  connection: Integrations[K]
): void {
  const next = { ...getSnapshot(), [name]: connection };
  if (!connection) {
    delete next[name];
  }
  current = next;
  if (Object.keys(next).length === 0) {
    storageRemove(INTEGRATIONS_STORAGE_KEY);
  } else {
    storageSetJSON(INTEGRATIONS_STORAGE_KEY, next);
  }
  notify();
}
