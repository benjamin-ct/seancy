// Client Jellyfin (10.8 et suivants) : connexion, bibliothèque et titres vus.
// Appels directs du navigateur, voir request.ts.
import type { EpisodeRef } from "../types/library.ts";
import type { MediaType } from "../types/tmdb.ts";
import type { JellyfinConnection } from "./connections.ts";
import {
  asNumber,
  asRecord,
  asRecords,
  asString,
  IntegrationError,
  requestJson,
} from "./request.ts";

export interface JellyfinTitle {
  itemId: string;
  mediaType: MediaType;
  tmdbId: number;
  /** Film vu, ou série dont tous les épisodes présents sur le serveur sont vus. */
  played: boolean;
  lastPlayedAt: number | null;
}

/** Épisode vu, rattaché à sa série par l'identifiant Jellyfin de celle-ci. */
export interface JellyfinEpisode extends EpisodeRef {
  seriesItemId: string;
  lastPlayedAt: number | null;
}

const PAGE_SIZE = 1000;
// Une grande bibliothèque met du temps à répondre, surtout sur un petit NAS.
const LIST_TIMEOUT_MS = 60_000;

function authHeader(deviceId: string, token?: string): Record<string, string> {
  const parts = [
    'MediaBrowser Client="Seancy"',
    'Device="Seancy"',
    `DeviceId="${deviceId}"`,
    'Version="1.0"',
    ...(token ? [`Token="${token}"`] : []),
  ];
  return { Authorization: parts.join(", ") };
}

function call(
  connection: JellyfinConnection,
  path: string,
  options: { method?: "POST"; timeoutMs?: number } = {}
): Promise<unknown> {
  return requestJson(`${connection.url}${path}`, {
    ...options,
    headers: authHeader(connection.deviceId, connection.token),
  });
}

export async function connectJellyfin(
  url: string,
  username: string,
  password: string,
  deviceId: string
): Promise<JellyfinConnection> {
  const info = asRecord(await requestJson(`${url}/System/Info/Public`));
  const serverId = asString(info.Id);
  if (!serverId) {
    throw new IntegrationError("unsupported");
  }
  const session = asRecord(
    await requestJson(`${url}/Users/AuthenticateByName`, {
      method: "POST",
      headers: authHeader(deviceId),
      body: { Username: username, Pw: password },
    })
  );
  const user = asRecord(session.User);
  const token = asString(session.AccessToken);
  const userId = asString(user.Id);
  if (!token || !userId) {
    throw new IntegrationError("unsupported");
  }
  return {
    url,
    token,
    deviceId,
    userId,
    userName: asString(user.Name) || username,
    serverId,
    serverName: asString(info.ServerName) || "Jellyfin",
    autoImport: true,
    importedUntil: null,
  };
}

/** Ferme la session côté Jellyfin : le jeton ne marche plus ensuite. */
export async function logoutJellyfin(connection: JellyfinConnection): Promise<void> {
  await call(connection, "/Sessions/Logout", { method: "POST" });
}

function playedAt(userData: Record<string, unknown>): number | null {
  const time = Date.parse(asString(userData.LastPlayedDate));
  return Number.isNaN(time) ? null : time;
}

/** `keep` : la lecture s'arrête à la première page qui contient un élément écarté. */
async function listItems(
  connection: JellyfinConnection,
  params: Record<string, string>,
  keep: (item: Record<string, unknown>) => boolean = () => true,
  pageSize = PAGE_SIZE
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  for (;;) {
    const query = new URLSearchParams({
      userId: connection.userId,
      recursive: "true",
      enableImages: "false",
      enableUserData: "true",
      sortBy: "SortName",
      startIndex: String(items.length),
      limit: String(pageSize),
      ...params,
    });
    const page = asRecord(
      await call(connection, `/Items?${query}`, { timeoutMs: LIST_TIMEOUT_MS })
    );
    const kept = asRecords(page.Items).filter(keep);
    items.push(...kept);
    if (kept.length < pageSize) {
      return items;
    }
  }
}

function toTitles(items: Record<string, unknown>[]): JellyfinTitle[] {
  return items.flatMap((item): JellyfinTitle[] => {
    // Le nom du fournisseur peut changer de casse selon l'extension Jellyfin.
    const tmdb = Object.entries(asRecord(item.ProviderIds)).find(
      ([name]) => name.toLowerCase() === "tmdb"
    );
    const tmdbId = Number(tmdb?.[1]);
    const itemId = asString(item.Id);
    if (!itemId || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      return [];
    }
    const userData = asRecord(item.UserData);
    return [
      {
        itemId,
        mediaType: item.Type === "Series" ? "tv" : "movie",
        tmdbId,
        played: userData.Played === true,
        lastPlayedAt: playedAt(userData),
      },
    ];
  });
}

function toEpisodes(items: Record<string, unknown>[]): JellyfinEpisode[] {
  return items.flatMap((item): JellyfinEpisode[] => {
    const seriesItemId = asString(item.SeriesId);
    const seasonNumber = asNumber(item.ParentIndexNumber);
    const first = asNumber(item.IndexNumber);
    // Saison 0 (épisodes spéciaux) laissée de côté, comme « Marquer la série
    // comme vue » (voir modules/detail/useSeasonEpisodes.ts).
    if (!seriesItemId || !seasonNumber || seasonNumber < 1 || first === null) {
      return [];
    }
    // Fichier qui regroupe plusieurs épisodes (S01E01-E02).
    const last = Math.min(Math.max(asNumber(item.IndexNumberEnd) ?? first, first), first + 20);
    const lastPlayedAt = playedAt(asRecord(item.UserData));
    return Array.from({ length: last - first + 1 }, (_, i) => ({
      seriesItemId,
      seasonNumber,
      episodeNumber: first + i,
      lastPlayedAt,
    }));
  });
}

/** Films et séries du serveur rattachés à TMDB (les autres sont ignorés). */
export async function listJellyfinTitles(connection: JellyfinConnection): Promise<JellyfinTitle[]> {
  return toTitles(
    await listItems(connection, { includeItemTypes: "Movie,Series", fields: "ProviderIds" })
  );
}

export async function listPlayedEpisodes(
  connection: JellyfinConnection
): Promise<JellyfinEpisode[]> {
  return toEpisodes(
    await listItems(connection, { includeItemTypes: "Episode", filters: "IsPlayed" })
  );
}

const RECENT_PAGE_SIZE = 100;
const SERIES_PER_REQUEST = 50;

/** Ce qui a été vu après `since` (heure du serveur) : une seule petite requête
 * quand rien n'a changé, sans relire toute la bibliothèque. Un titre vu sans
 * date est laissé à l'import complet. */
export async function listPlayedSince(
  connection: JellyfinConnection,
  since: number
): Promise<{ titles: JellyfinTitle[]; episodes: JellyfinEpisode[] }> {
  const items = await listItems(
    connection,
    {
      includeItemTypes: "Movie,Episode",
      filters: "IsPlayed",
      fields: "ProviderIds",
      sortBy: "DatePlayed",
      sortOrder: "Descending",
    },
    (item) => (playedAt(asRecord(item.UserData)) ?? 0) > since,
    RECENT_PAGE_SIZE
  );
  const episodes = toEpisodes(items.filter((item) => item.Type === "Episode"));
  // L'identifiant TMDB d'un épisode n'est pas celui de sa série : on lit les séries.
  const seriesIds = [...new Set(episodes.map((episode) => episode.seriesItemId))];
  const series: Record<string, unknown>[] = [];
  for (let i = 0; i < seriesIds.length; i += SERIES_PER_REQUEST) {
    series.push(
      ...(await listItems(connection, {
        ids: seriesIds.slice(i, i + SERIES_PER_REQUEST).join(","),
        fields: "ProviderIds",
      }))
    );
  }
  return {
    titles: toTitles([...items.filter((item) => item.Type === "Movie"), ...series]),
    episodes,
  };
}

export async function markJellyfinPlayed(
  connection: JellyfinConnection,
  itemId: string
): Promise<void> {
  const item = encodeURIComponent(itemId);
  const user = encodeURIComponent(connection.userId);
  try {
    await call(connection, `/UserPlayedItems/${item}?userId=${user}`, { method: "POST" });
  } catch (err) {
    // Jellyfin 10.8 : ancienne adresse.
    if (!(err instanceof IntegrationError) || err.status !== 404) {
      throw err;
    }
    await call(connection, `/Users/${user}/PlayedItems/${item}`, { method: "POST" });
  }
}

/** Page du titre dans l'interface web de Jellyfin. */
export function jellyfinItemUrl(connection: JellyfinConnection, itemId: string): string {
  const query = new URLSearchParams({ id: itemId, serverId: connection.serverId });
  return `${connection.url}/web/#/details?${query}`;
}

// Liste gardée quelques minutes : la fiche détail cherche un titre par son
// identifiant TMDB, ce que l'API de Jellyfin ne sait pas faire directement.
const TITLES_TTL_MS = 10 * 60_000;
let titlesCache: { key: string; at: number; titles: Promise<JellyfinTitle[]> } | null = null;

export function getJellyfinTitles(
  connection: JellyfinConnection,
  { fresh = false } = {}
): Promise<JellyfinTitle[]> {
  const key = `${connection.url}|${connection.token}`;
  if (!fresh && titlesCache?.key === key && Date.now() - titlesCache.at < TITLES_TTL_MS) {
    return titlesCache.titles;
  }
  const titles = listJellyfinTitles(connection);
  const entry = { key, at: Date.now(), titles };
  titlesCache = entry;
  titles.catch(() => {
    if (titlesCache === entry) {
      titlesCache = null;
    }
  });
  return titles;
}

export function forgetJellyfinTitles(): void {
  titlesCache = null;
}
