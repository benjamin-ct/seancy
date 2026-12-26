// Serveurs personnels reliés (Réglages › Intégrations), tels que cet appareil
// les connaît. Ils sont enregistrés sur le compte par accountSync.ts ; cette
// copie sert dès l'ouverture de l'app et disparaît à la déconnexion (voir
// core/lib/accountStorage.ts).
import { useSyncExternalStore } from "react";
import { storageGetJSON, storageRemove, storageSetJSON } from "../../shared/lib/storage.ts";
import {
  cleanIntegrations,
  isIntegrationName,
  mergeAccount,
  type AccountIntegrations,
  type IntegrationName,
  type Integrations,
} from "./connections.ts";

const INTEGRATIONS_STORAGE_KEY = "seancy.integrations.v1";
// Gardé lui aussi : un changement fait hors connexion part à la prochaine ouverture.
const PENDING_STORAGE_KEY = "seancy.integrations.pending.v1";

export type AccountSyncStatus =
  /** Compte pas encore lu depuis l'ouverture de l'app. */
  | "starting"
  | "synced"
  | "failed"
  /** Le Worker n'a pas de clé de chiffrement : rien n'est enregistré sur le compte. */
  | "unavailable";

interface Snapshot {
  integrations: Integrations;
  /** Changés ici et pas encore enregistrés sur le compte. */
  pending: IntegrationName[];
}

let snapshot: Snapshot | null = null;
let accountStatus: AccountSyncStatus = "starting";
const listeners = new Set<() => void>();

function read(): Snapshot {
  if (!snapshot) {
    const pending = storageGetJSON<unknown>(PENDING_STORAGE_KEY, []);
    snapshot = {
      integrations: cleanIntegrations(storageGetJSON<unknown>(INTEGRATIONS_STORAGE_KEY, {})),
      pending: Array.isArray(pending) ? pending.filter(isIntegrationName) : [],
    };
  }
  return snapshot;
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function store(key: string, value: Integrations | IntegrationName[]): void {
  if (Object.keys(value).length === 0) {
    storageRemove(key);
  } else {
    storageSetJSON(key, value);
  }
}

function write(next: Snapshot): void {
  snapshot = next;
  store(INTEGRATIONS_STORAGE_KEY, next.integrations);
  store(PENDING_STORAGE_KEY, next.pending);
  notify();
}

// Changement fait dans un autre onglet.
function onStorage(event: StorageEvent): void {
  if (
    event.key === INTEGRATIONS_STORAGE_KEY ||
    event.key === PENDING_STORAGE_KEY ||
    event.key === null
  ) {
    snapshot = null;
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

export function getIntegrations(): Integrations {
  return read().integrations;
}

export function getPendingIntegrations(): IntegrationName[] {
  return read().pending;
}

export function useIntegrations(): Integrations {
  return useSyncExternalStore(subscribe, getIntegrations);
}

export function usePendingIntegrations(): IntegrationName[] {
  return useSyncExternalStore(subscribe, getPendingIntegrations);
}

export function useAccountSyncStatus(): AccountSyncStatus {
  return useSyncExternalStore(subscribe, () => accountStatus);
}

export function setAccountSyncStatus(status: AccountSyncStatus): void {
  if (status !== accountStatus) {
    accountStatus = status;
    notify();
  }
}

/** `undefined` retire le serveur. L'envoi au compte suit (accountSync.ts). */
export function saveIntegration<K extends IntegrationName>(
  name: K,
  connection: Integrations[K]
): void {
  const { integrations, pending } = read();
  const next = { ...integrations, [name]: connection };
  if (!connection) {
    delete next[name];
  }
  write({ integrations: next, pending: [...pending.filter((other) => other !== name), name] });
}

/** `sent` est enregistré sur le compte ; un changement fait entre-temps reste à envoyer. */
export function markIntegrationSent<K extends IntegrationName>(
  name: K,
  sent: Integrations[K]
): void {
  const { integrations, pending } = read();
  if (JSON.stringify(integrations[name]) === JSON.stringify(sent)) {
    write({ integrations, pending: pending.filter((other) => other !== name) });
  }
}

export function applyAccountIntegrations(account: AccountIntegrations): void {
  const { integrations, pending } = read();
  const next = mergeAccount(integrations, pending, account);
  if (JSON.stringify(next) !== JSON.stringify({ integrations, pending })) {
    write(next);
  }
}
