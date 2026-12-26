// Serveurs reliés ↔ compte Seancy (worker/integrations.ts) : ce qui change sur
// cet appareil est envoyé, puis le compte est relu. Déclenché par
// core/context/IntegrationsAccountSync.tsx.
import { logWarn } from "../logger.ts";
import { syncClientHeaders } from "../sync/liveSync.ts";
import { cleanIntegrations, isIntegrationName, type IntegrationName } from "./connections.ts";
import {
  applyAccountIntegrations,
  getIntegrations,
  getPendingIntegrations,
  markIntegrationSent,
  setAccountSyncStatus,
  type AccountSyncStatus,
} from "./store.ts";

class SyncError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`integrations sync: ${status}`);
    this.status = status;
  }
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`/api/integrations${path}`, init);
  if (!res.ok) {
    throw new SyncError(res.status);
  }
  return res;
}

async function push(name: IntegrationName): Promise<void> {
  const connection = getIntegrations()[name];
  await request(
    `/${name}`,
    connection
      ? {
          method: "PUT",
          headers: { "content-type": "application/json", ...syncClientHeaders() },
          body: JSON.stringify(connection),
        }
      : { method: "DELETE", headers: syncClientHeaders() }
  );
  markIntegrationSent(name, connection);
}

async function pull(): Promise<void> {
  const data = (await (await request("")).json()) as {
    connections?: unknown;
    unreadable?: unknown;
  };
  applyAccountIntegrations({
    connections: cleanIntegrations(data.connections),
    unreadable: Array.isArray(data.unreadable) ? data.unreadable.filter(isIntegrationName) : [],
  });
}

async function run(): Promise<void> {
  let status: AccountSyncStatus = "synced";
  // Chaque étape est indépendante : un envoi refusé n'empêche pas de lire le reste.
  for (const step of [...getPendingIntegrations().map((name) => () => push(name)), pull]) {
    try {
      await step();
    } catch (err) {
      // 503 : clé de chiffrement pas encore réglée sur le Worker, rien d'anormal ici.
      if (err instanceof SyncError && err.status === 503) {
        status = "unavailable";
        break;
      }
      status = "failed";
      logWarn("Seancy : synchronisation des serveurs reliés impossible.", err);
    }
  }
  setAccountSyncStatus(status);
}

let queue: Promise<void> = Promise.resolve();

/** Un passage à la fois : une lecture partie avant un envoi ne peut pas l'annuler. */
export function syncIntegrations(): Promise<void> {
  queue = queue.then(run);
  return queue;
}
