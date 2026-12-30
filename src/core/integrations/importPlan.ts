// Import des titres vus sur Jellyfin : ce qu'il reste à ajouter à la
// bibliothèque Seancy. Logique pure, testée par scripts/verify-integrations.ts.
// L'import ne fait qu'ajouter : il ne retire ni ne décoche jamais rien.
import type { EpisodeRef, LibraryItem } from "../types/library.ts";
import type { EpisodeAirInfo, MediaType, Season } from "../types/tmdb.ts";
import type { JellyfinEpisode, JellyfinTitle } from "./jellyfin.ts";

export interface ImportCandidate {
  mediaType: MediaType;
  tmdbId: number;
  /** Date du dernier visionnage connue de Jellyfin. */
  watchedAt: number | null;
  /** Séries : épisodes vus sur Jellyfin et pas encore cochés sur Seancy. */
  episodes: EpisodeRef[];
}

function episodeKey({ seasonNumber, episodeNumber }: EpisodeRef): string {
  return `${seasonNumber}-${episodeNumber}`;
}

function latest(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.max(a, b);
}

const DAY_MS = 24 * 60 * 60_000;

/** Date de visionnage la plus récente, 0 s'il n'y en a aucune. Point de départ
 * de l'import automatique suivant. */
export function latestPlayedAt(
  titles: JellyfinTitle[],
  episodes: JellyfinEpisode[],
  now = Date.now()
): number {
  const dates = [
    // Un film commencé a une date lui aussi, mais n'est pas encore vu.
    ...titles.filter((title) => title.mediaType === "movie" && title.played),
    ...episodes,
  ].map((item) => item.lastPlayedAt ?? 0);
  // Une date absurde (2099) ferait ignorer tout ce qui est vu d'ici là.
  return dates.reduce((max, date) => (date > max && date < now + DAY_MS ? date : max), 0);
}

export function planImport(
  titles: JellyfinTitle[],
  episodes: JellyfinEpisode[],
  library: { watched: LibraryItem[]; watchlist: LibraryItem[] }
): ImportCandidate[] {
  const watchedMovies = new Set(
    library.watched.filter((item) => item.mediaType === "movie").map((item) => item.id)
  );
  const knownEpisodes = new Map(
    [...library.watchlist, ...library.watched]
      .filter((item) => item.mediaType === "tv")
      .map((item) => [item.id, new Set(item.watchedEpisodes)])
  );
  const episodesBySeries = new Map<string, JellyfinEpisode[]>();
  for (const episode of episodes) {
    const list = episodesBySeries.get(episode.seriesItemId);
    if (list) {
      list.push(episode);
    } else {
      episodesBySeries.set(episode.seriesItemId, [episode]);
    }
  }

  // Un même titre peut exister en double sur le serveur (version 4K à part).
  const plan = new Map<string, ImportCandidate>();
  for (const title of titles) {
    const key = `${title.mediaType}:${title.tmdbId}`;
    const previous = plan.get(key);
    if (title.mediaType === "movie") {
      if (title.played && !watchedMovies.has(title.tmdbId)) {
        plan.set(key, {
          mediaType: "movie",
          tmdbId: title.tmdbId,
          watchedAt: latest(title.lastPlayedAt, previous?.watchedAt ?? null),
          episodes: [],
        });
      }
      continue;
    }
    const known = knownEpisodes.get(title.tmdbId);
    const missing = new Map((previous?.episodes ?? []).map((ep) => [episodeKey(ep), ep]));
    let watchedAt = previous?.watchedAt ?? null;
    for (const { seasonNumber, episodeNumber, lastPlayedAt } of episodesBySeries.get(
      title.itemId
    ) ?? []) {
      const ref = { seasonNumber, episodeNumber };
      if (!known?.has(episodeKey(ref))) {
        missing.set(episodeKey(ref), ref);
        watchedAt = latest(watchedAt, lastPlayedAt);
      }
    }
    if (missing.size > 0) {
      plan.set(key, {
        mediaType: "tv",
        tmdbId: title.tmdbId,
        watchedAt,
        episodes: [...missing.values()],
      });
    }
  }
  return [...plan.values()];
}

/** Tous les épisodes déjà diffusés (hors saison 0) sont-ils vus ? Jellyfin dit
 * « vue » d'une série dès que les épisodes présents sur le serveur le sont,
 * même s'il manque des saisons : on compare donc à TMDB. */
export function isSeriesComplete(
  watchedKeys: Iterable<string>,
  seasons: Season[] | undefined,
  lastAired: EpisodeAirInfo | null | undefined
): boolean {
  if (!lastAired || lastAired.season_number < 1) {
    return false;
  }
  const watched = new Set(watchedKeys);
  for (const season of seasons ?? []) {
    if (season.season_number < 1 || season.season_number > lastAired.season_number) {
      continue;
    }
    const count =
      season.season_number === lastAired.season_number
        ? lastAired.episode_number
        : season.episode_count;
    for (let episode = 1; episode <= count; episode++) {
      if (!watched.has(`${season.season_number}-${episode}`)) {
        return false;
      }
    }
  }
  return watched.has(`${lastAired.season_number}-${lastAired.episode_number}`);
}
