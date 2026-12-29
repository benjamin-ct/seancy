// Import des titres vus sur Jellyfin (Réglages › Intégrations) : lit le
// serveur, complète chaque titre avec sa fiche TMDB (affiche, genres, durée),
// puis l'ajoute à la bibliothèque par lots.
import { estimateRuntimeMinutes, getImportDetails } from "../../core/api/tmdb.ts";
import type { JellyfinConnection } from "../../core/integrations/connections.ts";
import { isSeriesComplete, planImport } from "../../core/integrations/importPlan.ts";
import { getJellyfinTitles, listPlayedEpisodes } from "../../core/integrations/jellyfin.ts";
import type { ImportedTitle, LibraryItem } from "../../core/types/library.ts";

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
  library: { watched: LibraryItem[]; watchlist: LibraryItem[] };
  save: (titles: ImportedTitle[]) => void;
  onProgress: (done: number, total: number) => void;
  signal: AbortSignal;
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

export async function importFromJellyfin(
  connection: JellyfinConnection,
  { library, save, onProgress, signal }: ImportOptions
): Promise<ImportResult> {
  const [titles, episodes] = await Promise.all([
    getJellyfinTitles(connection, { fresh: true }),
    listPlayedEpisodes(connection),
  ]);
  const plan = planImport(titles, episodes, library);
  const result: ImportResult = { movies: 0, series: 0, failed: 0 };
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
    } catch {
      // Titre retiré de TMDB, ou TMDB indisponible : compté, puis repris au
      // prochain import puisqu'il manque toujours à la bibliothèque.
      result.failed++;
    }
    if (batch.length >= BATCH_SIZE) {
      flush();
    }
    if (index < plan.length - 1) {
      await pause(Math.max(0, PACE_MS - (Date.now() - started)), signal);
    }
  }
  flush();
  return result;
}
