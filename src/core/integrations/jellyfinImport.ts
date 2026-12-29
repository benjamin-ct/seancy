// Import des titres vus sur Jellyfin : lit le serveur, complète chaque titre
// avec sa fiche TMDB (affiche, genres, durée), puis l'ajoute à la bibliothèque
// par lots. Lancé par core/context/JellyfinImportContext.tsx.
import { estimateRuntimeMinutes, getImportDetails } from "../api/tmdb.ts";
import { TmdbHttpError } from "../api/tmdbClient.ts";
import type { ImportedTitle, LibraryItem } from "../types/library.ts";
import type { JellyfinConnection } from "./connections.ts";
import { isSeriesComplete, latestPlayedAt, planImport } from "./importPlan.ts";
import {
  forgetJellyfinTitles,
  getJellyfinTitles,
  listPlayedEpisodes,
  listPlayedSince,
} from "./jellyfin.ts";

// Le proxy TMDB accepte 120 requêtes par minute et par adresse IP
// (worker/index.ts) : une fiche toutes les 600 ms en laisse au reste du site.
const PACE_MS = 600;
// Un lot est enregistré sur le compte avant le suivant : une page fermée en
// cours d'import ne perd que le dernier lot. Bien en dessous des 500 titres
// acceptés par envoi (MAX_SYNC_BATCH, worker/validate.ts).
const BATCH_SIZE = 20;

export interface ImportResult {
  movies: number;
  series: number;
  failed: number;
}

export interface ImportOptions {
  /** Ne lire que ce qui a été vu après cette date ; `null` : toute la bibliothèque. */
  since: number | null;
  library: { watched: LibraryItem[]; watchlist: LibraryItem[] };
  save: (titles: ImportedTitle[]) => void;
  onProgress: (done: number, total: number) => void;
  signal: AbortSignal;
}

export interface ImportOutcome {
  result: ImportResult;
  /** Date de visionnage la plus récente lue sur le serveur. */
  until: number;
  /** TMDB indisponible pour au moins un titre : à relire la prochaine fois. */
  retry: boolean;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

async function readServer(connection: JellyfinConnection, since: number | null) {
  if (since !== null) {
    return listPlayedSince(connection, since);
  }
  const [titles, episodes] = await Promise.all([
    getJellyfinTitles(connection, { fresh: true }),
    listPlayedEpisodes(connection),
  ]);
  return { titles, episodes };
}

export async function importFromJellyfin(
  connection: JellyfinConnection,
  { since, library, save, onProgress, signal }: ImportOptions
): Promise<ImportOutcome> {
  const { titles, episodes } = await readServer(connection, since);
  const plan = planImport(titles, episodes, library);
  const result: ImportResult = { movies: 0, series: 0, failed: 0 };
  let retry = false;
  const knownSeries = new Map(
    [...library.watchlist, ...library.watched]
      .filter((item) => item.mediaType === "tv")
      .map((item) => [item.id, item.watchedEpisodes ?? []])
  );

  let batch: ImportedTitle[] = [];
  function flush() {
    if (batch.length > 0) {
      save(batch);
      batch = [];
    }
  }

  for (const [index, candidate] of plan.entries()) {
    if (signal.aborted) {
      break;
    }
    onProgress(index, plan.length);
    const { mediaType, tmdbId, watchedAt } = candidate;
    const started = Date.now();
    try {
      const details = await getImportDetails(mediaType, tmdbId);
      batch.push({
        item: {
          id: tmdbId,
          mediaType,
          title: details.title || details.name || "",
          posterPath: details.poster_path ?? null,
          date: details.release_date || details.first_air_date,
          genreIds: details.genres?.map((genre) => genre.id) ?? [],
          runtimeMinutes: estimateRuntimeMinutes(details, mediaType),
        },
        watched:
          mediaType === "movie" ||
          isSeriesComplete(
            [
              ...(knownSeries.get(tmdbId) ?? []),
              ...candidate.episodes.map((ep) => `${ep.seasonNumber}-${ep.episodeNumber}`),
            ],
            details.seasons,
            details.last_episode_to_air
          ),
        episodes: candidate.episodes,
        watchedAt,
      });
      if (mediaType === "movie") {
        result.movies++;
      } else {
        result.series++;
      }
    } catch (err) {
      result.failed++;
      // Titre retiré de TMDB : réessayer n'y changerait rien.
      retry ||= !(err instanceof TmdbHttpError && err.status === 404);
    }
    if (batch.length >= BATCH_SIZE) {
      flush();
    }
    if (index < plan.length - 1) {
      await pause(Math.max(0, PACE_MS - (Date.now() - started)), signal);
    }
  }
  flush();
  if (since !== null && plan.length > 0) {
    // La fiche d'un titre vu à l'instant ne doit pas le dire encore à voir.
    forgetJellyfinTitles();
  }
  return { result, until: Math.max(since ?? 0, latestPlayedAt(titles, episodes)), retry };
}
