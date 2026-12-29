// Serveurs reliés (Réglages › Intégrations) : forme commune à l'appareil
// (store.ts) et au compte (worker/integrations.ts), et contrôle de ce qui vient
// de l'un ou de l'autre. Logique pure, testée par scripts/verify-integrations.ts.
import { parsePublicServerUrl, parseServerUrl } from "./serverUrl.ts";

export const INTEGRATION_NAMES = ["jellyfin", "seerr", "radarr", "sonarr"] as const;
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
  /** Importer les titres vus sans clic (core/context/JellyfinImport.tsx). */
  autoImport: boolean;
  /** Date de visionnage la plus récente déjà importée (heure du serveur), `null`
   * avant le premier import complet, toujours lancé à la main. L'import
   * automatique ne lit que ce qui est plus récent : un titre retiré de Seancy
   * n'y revient donc pas. */
  importedUntil: number | null;
}

/** Seerr (ex-Overseerr et Jellyseerr). Appelé par le Worker, voir worker/seerr.ts. */
export interface SeerrServer {
  url: string;
  /** Clé d'administration : Seerr n'en a pas d'autre. */
  apiKey: string;
}

export interface SeerrConnection extends SeerrServer {
  /** Compte Seerr choisi par l'utilisateur : ses demandes sont faites en son nom. */
  userId: number;
  userName: string;
  /** Reçoit les demandes ; sinon ce sont Radarr et Sonarr (voir requestTarget). */
  active: boolean;
}

/** Compte de Seerr, proposé au moment de relier le serveur. */
export interface SeerrUser {
  id: number;
  name: string;
}

/** Où en est un titre dans Seerr. `none` : jamais demandé. */
export type SeerrStatus = "none" | "pending" | "processing" | "partial" | "available";

/** Ce que le Worker répond quand un appel à Seerr n'aboutit pas. */
export const SEERR_ERROR_KINDS = [
  /** Le Worker n'arrive pas à joindre le serveur depuis Internet. */
  "offline",
  "unauthorized",
  /** Le serveur répond, mais ce n'est pas Seerr. */
  "unsupported",
  /** Demande refusée par Seerr : titre bloqué, quota ou droits. */
  "refused",
  /** Serveur pas (encore) enregistré sur le compte, d'où le Worker lit la clé. */
  "notSaved",
  "failed",
] as const;
export type SeerrErrorKind = (typeof SEERR_ERROR_KINDS)[number];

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
  seerr?: SeerrConnection;
  radarr?: ArrConnection;
  sonarr?: ArrConnection;
}

export type RequestTarget = "seerr" | "arr";

/** Qui reçoit les demandes faites depuis une fiche : Seerr, ou Radarr et Sonarr,
 * jamais les deux. Seerr par défaut. Tant que rien n'est relié du côté choisi,
 * l'autre continue de servir. */
export function requestTarget({ seerr, radarr, sonarr }: Integrations): RequestTarget {
  const hasArr = Boolean(radarr || sonarr);
  if (!seerr) {
    return hasArr ? "arr" : "seerr";
  }
  return seerr.active || !hasArr ? "seerr" : "arr";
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
    autoImport: raw.autoImport !== false,
    importedUntil: Number.isSafeInteger(raw.importedUntil) ? (raw.importedUntil as number) : null,
  };
}

/** Adresse et clé seulement, avant le choix du compte. */
export function cleanSeerrServer(raw: Record<string, unknown>): SeerrServer | null {
  const parsed = parsePublicServerUrl(cleanText(raw.url) ?? "");
  const apiKey = cleanText(raw.apiKey);
  // Une clé part en en-tête HTTP : ni espace ni caractère accentué.
  if (!parsed.ok || !apiKey || !/^[\x21-\x7e]+$/.test(apiKey)) {
    return null;
  }
  return { url: parsed.url, apiKey };
}

function cleanSeerr(raw: Record<string, unknown>): SeerrConnection | null {
  const server = cleanSeerrServer(raw);
  const userId = raw.userId as number;
  if (!server || !Number.isSafeInteger(userId) || userId <= 0) {
    return null;
  }
  return {
    ...server,
    userId,
    userName: cleanText(raw.userName) ?? `#${userId}`,
    active: raw.active !== false,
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
} = { jellyfin: cleanJellyfin, seerr: cleanSeerr, radarr: cleanArr, sonarr: cleanArr };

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
