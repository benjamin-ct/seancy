// Client Radarr (films, 3 et suivants) et Sonarr (séries, 4 et suivants) : même
// API v3 et même clé. Appels directs du navigateur, voir request.ts.
import {
  asNumber,
  asRecord,
  asRecords,
  asString,
  IntegrationError,
  requestJson,
} from "./request.ts";

export type ArrApp = "radarr" | "sonarr";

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

export interface ArrChoices {
  qualityProfiles: { id: number; name: string }[];
  rootFolders: string[];
}

export interface ArrStatus {
  monitored: boolean;
  /** Fichiers présents et attendus (film : sur 1 ; série : épisodes). */
  files: number;
  total: number;
}

const APPS: Record<ArrApp, { appName: string; minVersion: number }> = {
  radarr: { appName: "Radarr", minVersion: 3 },
  sonarr: { appName: "Sonarr", minVersion: 4 },
};

function call(
  server: ArrServer,
  path: string,
  options: { method?: "POST"; body?: unknown; timeoutMs?: number } = {}
): Promise<unknown> {
  return requestJson(`${server.url}/api/v3${path}`, {
    ...options,
    // En en-tête et pas dans l'adresse : une adresse finit dans les journaux.
    headers: { "X-Api-Key": server.apiKey },
  });
}

/** Vérifie l'adresse et la clé, puis renvoie les profils et dossiers proposés. */
export async function loadArrChoices(app: ArrApp, server: ArrServer): Promise<ArrChoices> {
  const status = asRecord(await call(server, "/system/status"));
  const { appName, minVersion } = APPS[app];
  if (
    asString(status.appName) !== appName ||
    !(Number.parseInt(asString(status.version), 10) >= minVersion)
  ) {
    throw new IntegrationError("unsupported");
  }
  const [profiles, folders] = await Promise.all([
    call(server, "/qualityprofile"),
    call(server, "/rootfolder"),
  ]);
  return {
    qualityProfiles: asRecords(profiles).flatMap((p) => {
      const id = asNumber(p.id);
      return id === null ? [] : [{ id, name: asString(p.name) || String(id) }];
    }),
    rootFolders: asRecords(folders)
      .map((f) => asString(f.path))
      .filter(Boolean),
  };
}

function toStatus(app: ArrApp, item: Record<string, unknown>): ArrStatus {
  const monitored = item.monitored === true;
  if (app === "radarr") {
    return { monitored, files: item.hasFile === true ? 1 : 0, total: 1 };
  }
  const stats = asRecord(item.statistics);
  return {
    monitored,
    files: asNumber(stats.episodeFileCount) ?? 0,
    total: asNumber(stats.episodeCount) ?? 0,
  };
}

// Radarr connaît l'identifiant TMDB ; Sonarr travaille avec celui de TheTVDB.
function idParam(app: ArrApp): "tmdbId" | "tvdbId" {
  return app === "radarr" ? "tmdbId" : "tvdbId";
}

/** État du titre sur le serveur, `null` s'il n'y est pas. */
export async function getArrStatus(
  app: ArrApp,
  server: ArrServer,
  externalId: number
): Promise<ArrStatus | null> {
  const param = idParam(app);
  const path = app === "radarr" ? "/movie" : "/series";
  // Filtre refait ici : une version qui ignorerait le paramètre renverrait tout.
  const found = asRecords(await call(server, `${path}?${param}=${externalId}`)).find(
    (item) => item[param] === externalId
  );
  return found ? toStatus(app, found) : null;
}

/** Corps de l'ajout : la fiche trouvée par le serveur, plus les choix de l'utilisateur. */
export function buildArrPayload(
  app: ArrApp,
  found: Record<string, unknown>,
  connection: ArrConnection
): Record<string, unknown> {
  const common = {
    ...found,
    qualityProfileId: connection.qualityProfileId,
    rootFolderPath: connection.rootFolderPath,
  };
  if (app === "radarr") {
    return {
      ...common,
      monitored: true,
      minimumAvailability: "released",
      addOptions: { searchForMovie: connection.searchOnAdd },
    };
  }
  return {
    ...common,
    monitored: connection.monitor !== "none",
    seasonFolder: true,
    addOptions: {
      monitor: connection.monitor,
      searchForMissingEpisodes: connection.searchOnAdd && connection.monitor !== "none",
    },
  };
}

export async function addToArr(
  app: ArrApp,
  connection: ArrConnection,
  externalId: number
): Promise<ArrStatus> {
  const lookup =
    app === "radarr"
      ? `/movie/lookup?term=${encodeURIComponent(`tmdb:${externalId}`)}`
      : `/series/lookup?term=${encodeURIComponent(`tvdb:${externalId}`)}`;
  // La recherche passe par le service en ligne de Radarr ou Sonarr, parfois lent.
  const found = asRecords(await call(connection, lookup, { timeoutMs: 30_000 })).find(
    (item) => item[idParam(app)] === externalId
  );
  if (!found) {
    throw new IntegrationError("failed", 404);
  }
  const added = asRecord(
    await call(connection, app === "radarr" ? "/movie" : "/series", {
      method: "POST",
      body: buildArrPayload(app, found, connection),
      timeoutMs: 30_000,
    })
  );
  return toStatus(app, added);
}
