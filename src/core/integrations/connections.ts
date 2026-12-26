// Serveurs reliés (Réglages › Intégrations) : forme commune à l'appareil
// (store.ts) et au compte (worker/integrations.ts), et contrôle de ce qui vient
// de l'un ou de l'autre. Logique pure, testée par scripts/verify-integrations.ts.
import { parseServerUrl } from "./serverUrl.ts";

export const INTEGRATION_NAMES = ["jellyfin", "radarr", "sonarr"] as const;
export type IntegrationName = (typeof INTEGRATION_NAMES)[number];

export interface JellyfinConnection {
  url: string;
  /** Jeton de session donné par Jellyfin ; le mot de passe n'est jamais gardé. */
  token: string;
  deviceId: string;
  userId: string;
  userName: string;
  serverId: string;
  serverName: string;
}

/** Ce que Sonarr surveille quand on ajoute une série. */
export const SONARR_MONITOR_OPTIONS = ["all", "future", "firstSeason", "none"] as const;
export type SonarrMonitor = (typeof SONARR_MONITOR_OPTIONS)[number];

export interface ArrServer {
  url: string;
  apiKey: string;
}

export interface ArrConnection extends ArrServer {
  qualityProfileId: number;
  rootFolderPath: string;
  /** Lancer la recherche dès l'ajout. */
  searchOnAdd: boolean;
  /** Sonarr seulement. */
  monitor: SonarrMonitor;
}

export interface Integrations {
  jellyfin?: JellyfinConnection;
  radarr?: ArrConnection;
  sonarr?: ArrConnection;
}

/** Réponse de GET /api/integrations. */
export interface AccountIntegrations {
  connections: Integrations;
  /** Enregistrés, mais illisibles : la clé de chiffrement du Worker a changé. */
  unreadable: IntegrationName[];
}

export function isIntegrationName(value: unknown): value is IntegrationName {
  return INTEGRATION_NAMES.includes(value as IntegrationName);
}

const MAX_TEXT_LENGTH = 1000;

function cleanText(value: unknown): string | null {
  return typeof value === "string" && value && value.length <= MAX_TEXT_LENGTH ? value : null;
}

function cleanUrl(value: unknown): string | null {
  // http:// accepté ici : l'appareil a déjà refusé une adresse qu'il ne peut pas appeler.
  const parsed = parseServerUrl(cleanText(value) ?? "", false);
  return parsed.ok ? parsed.url : null;
}

function cleanJellyfin(raw: Record<string, unknown>): JellyfinConnection | null {
  const url = cleanUrl(raw.url);
  const token = cleanText(raw.token);
  const deviceId = cleanText(raw.deviceId);
  const userId = cleanText(raw.userId);
  const serverId = cleanText(raw.serverId);
  if (!url || !token || !deviceId || !userId || !serverId) {
    return null;
  }
  return {
    url,
    token,
    deviceId,
    userId,
    userName: cleanText(raw.userName) ?? "",
    serverId,
    serverName: cleanText(raw.serverName) ?? "Jellyfin",
  };
}

function cleanArr(raw: Record<string, unknown>): ArrConnection | null {
  const url = cleanUrl(raw.url);
  const apiKey = cleanText(raw.apiKey);
  const rootFolderPath = cleanText(raw.rootFolderPath);
  const { qualityProfileId } = raw;
  if (!url || !apiKey || !rootFolderPath || !Number.isSafeInteger(qualityProfileId)) {
    return null;
  }
  return {
    url,
    apiKey,
    qualityProfileId: qualityProfileId as number,
    rootFolderPath,
    searchOnAdd: raw.searchOnAdd === true,
    monitor: SONARR_MONITOR_OPTIONS.find((option) => option === raw.monitor) ?? "all",
  };
}

const CLEANERS: {
  [K in IntegrationName]: (raw: Record<string, unknown>) => NonNullable<Integrations[K]> | null;
} = { jellyfin: cleanJellyfin, radarr: cleanArr, sonarr: cleanArr };

/** Champs connus seulement, `null` si le serveur n'est pas utilisable. */
export function cleanConnection<K extends IntegrationName>(
  name: K,
  raw: unknown
): NonNullable<Integrations[K]> | null {
  return raw && typeof raw === "object" ? CLEANERS[name](raw as Record<string, unknown>) : null;
}

export function cleanIntegrations(raw: unknown): Integrations {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(
    INTEGRATION_NAMES.flatMap((name) => {
      const connection = cleanConnection(name, source[name]);
      return connection ? [[name, connection]] : [];
    })
  );
}

/** Ce que l'appareil garde après lecture du compte. Le compte fait foi, sauf
 * pour `pending` : ce qui a changé ici et n'y est pas encore enregistré. */
export function mergeAccount(
  local: Integrations,
  pending: readonly IntegrationName[],
  account: AccountIntegrations
): { integrations: Integrations; pending: IntegrationName[] } {
  // Illisible sur le compte mais connu ici : à renvoyer, plutôt qu'à perdre.
  const toSend = INTEGRATION_NAMES.filter(
    (name) => pending.includes(name) || (account.unreadable.includes(name) && local[name])
  );
  const integrations = Object.fromEntries(
    INTEGRATION_NAMES.flatMap((name) => {
      const mine = local[name];
      const theirs = account.connections[name];
      // Même contenu : même objet, pour ne pas relancer les requêtes d'une fiche ouverte.
      const same = JSON.stringify(mine) === JSON.stringify(theirs);
      const kept = toSend.includes(name) || same ? mine : theirs;
      return kept ? [[name, kept]] : [];
    })
  );
  return { integrations, pending: toSend };
}
