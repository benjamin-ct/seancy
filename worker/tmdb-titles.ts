// Branchement D1 + TMDB de worker/title-metadata.ts : titres de la
// bibliothèque et des listes perso vérifiés auprès de TMDB (à l'écriture, et à
// la lecture d'un contenu partagé) ou relus dans la langue de l'app, avec le
// cache partagé `tmdb_titles` (migration 0026). Voir title-metadata.ts pour
// les règles.
import type { Env } from "./types.ts";
import type { MediaTypeStr } from "./validate.ts";
import type { LocalizedTitle } from "../src/core/types/library.ts";
import { isPromptReadyLabel } from "./ai-suggestions-format.ts";
import { getLocaleForUser } from "./db.ts";
import { logError } from "./logger.ts";
import { getClientIp } from "./rate-limit.ts";
import { checkRateLimitInMemory } from "./rate-limit-memory.ts";
import {
  labelFromDetails,
  upsertLabelStatement,
  type ListedTitle,
  type TmdbLabelDetails,
} from "./title-labels.ts";
import { TmdbHttpError, tmdbFetch } from "./tmdb.ts";
import {
  accountTitleLanguage,
  declaredTitleLanguage,
  localizedTitles,
  metadataFromTmdbDetails,
  resolveTitles,
  resolveTitlesAnyLanguage,
  titleKeyOf,
  type CachedTitle,
  type FetchedTitle,
  type TitleKey,
  type TitleResolver,
  type TitleSource,
} from "./title-metadata.ts";

// Langue TMDB de l'app, posée par le client sur ses écritures de bibliothèque
// et de listes et sur ses lectures de titres (voir titleLanguageHeader dans
// src/core/api/titles.ts).
const TITLE_LANGUAGE_HEADER = "x-seancy-tmdb-language";

// Limite de 100 paramètres liés par requête D1, moins `media_type` et
// `language`.
const MAX_BOUND_IDS = 80;

// Plafonds d'appels TMDB par minute, par compte (ou par IP pour un visiteur
// sans compte), en mémoire et par isolat comme le proxy TMDB (voir
// rate-limit-memory.ts) : sans eux, un compte qui enverrait en boucle des
// identifiants jamais vus ferait taper TMDB 20 fois par requête, sur la clé
// partagée par tous les visiteurs. Lectures et écritures comptées à part :
// relire une grosse bibliothèque dans une autre langue ne doit pas laisser une
// note ou un ajout sans vérification.
type TitleUsage = "read" | "write";
const FETCHES_PER_MINUTE: Record<TitleUsage, number> = { read: 120, write: 60 };

interface TitleRow {
  tmdb_id: number;
  found: number;
  title: string | null;
  poster_path: string | null;
  genre_ids: string | null;
  fetched_at: number;
}

function parseGenreIds(raw: string | null): number[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function cachedFromRow(row: TitleRow): CachedTitle {
  return row.found
    ? {
        found: true,
        meta: {
          title: row.title,
          posterPath: row.poster_path,
          genreIds: parseGenreIds(row.genre_ids),
        },
        fetchedAt: row.fetched_at,
      }
    : { found: false, fetchedAt: row.fetched_at };
}

function d1TitleSource(
  request: Request,
  env: Env,
  userId: number | null,
  usage: TitleUsage
): TitleSource {
  const labels: ListedTitle[] = [];
  const caller = userId === null ? `ip:${getClientIp(request)}` : `user:${userId}`;
  return {
    async read(keys, language) {
      const statements: D1PreparedStatement[] = [];
      const mediaTypes: MediaTypeStr[] = [];
      for (const mediaType of ["movie", "tv"] as const) {
        const ids = keys.filter((key) => key.mediaType === mediaType).map((key) => key.id);
        for (let i = 0; i < ids.length; i += MAX_BOUND_IDS) {
          const chunk = ids.slice(i, i + MAX_BOUND_IDS);
          statements.push(
            env.DB.prepare(
              `SELECT tmdb_id, found, title, poster_path, genre_ids, fetched_at FROM tmdb_titles
                WHERE media_type = ? AND language = ? AND tmdb_id IN (${chunk.map(() => "?").join(", ")})`
            ).bind(mediaType, language, ...chunk)
          );
          mediaTypes.push(mediaType);
        }
      }
      const cached = new Map<string, CachedTitle>();
      if (statements.length === 0) {
        return cached;
      }
      const results = await env.DB.batch<TitleRow>(statements);
      results.forEach(({ results: rows }, index) => {
        for (const row of rows) {
          cached.set(
            titleKeyOf({ mediaType: mediaTypes[index], id: row.tmdb_id }),
            cachedFromRow(row)
          );
        }
      });
      return cached;
    },

    async fetch(key, language): Promise<FetchedTitle> {
      try {
        const data = await tmdbFetch<TmdbLabelDetails>(env, `/${key.mediaType}/${key.id}`, {
          language,
        });
        const label = labelFromDetails(key, data, language);
        if (isPromptReadyLabel(label)) {
          labels.push(label);
        }
        return { status: "found", meta: metadataFromTmdbDetails(key.mediaType, data) };
      } catch (err) {
        // 404 : identifiant que TMDB ne connaît pas. Tout le reste (429 après
        // réessais, panne, clé absente en local) laisse l'item tel quel.
        return err instanceof TmdbHttpError && err.status === 404
          ? { status: "missing" }
          : { status: "error" };
      }
    },

    async write(entries, language) {
      const now = Date.now();
      const upsert = env.DB.prepare(
        `INSERT INTO tmdb_titles
             (media_type, tmdb_id, language, found, title, poster_path, genre_ids, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (media_type, tmdb_id, language) DO UPDATE SET
             found = excluded.found,
             title = excluded.title,
             poster_path = excluded.poster_path,
             genre_ids = excluded.genre_ids,
             fetched_at = excluded.fetched_at`
      );
      try {
        await env.DB.batch([
          ...entries.map(({ key, entry }) =>
            upsert.bind(
              key.mediaType,
              key.id,
              language,
              entry.found ? 1 : 0,
              entry.found ? entry.meta.title : null,
              entry.found ? entry.meta.posterPath : null,
              entry.found ? JSON.stringify(entry.meta.genreIds) : null,
              entry.fetchedAt
            )
          ),
          ...labels.map((label) => upsertLabelStatement(env, label, now)),
        ]);
      } catch (err) {
        // Cache seulement : la requête de l'utilisateur passe quand même.
        logError("Fiches TMDB : mise en cache impossible.", err);
      }
    },

    allowFetch: () =>
      checkRateLimitInMemory(`tmdb-titles:${usage}:${caller}`, {
        limit: FETCHES_PER_MINUTE[usage],
        windowMs: 60_000,
      }),
  };
}

// Langue annoncée par le client, sinon celle du compte, sinon le français.
async function titleLanguageOf(request: Request, env: Env, userId: number | null) {
  return (
    declaredTitleLanguage(request.headers.get(TITLE_LANGUAGE_HEADER)) ??
    accountTitleLanguage(
      userId === null ? null : await getLocaleForUser(env.DB, userId).catch(() => null)
    )
  );
}

// Résolveur des titres d'une écriture de `userId`, ou d'un contenu partagé lu
// par `userId` (`null` : visiteur sans compte), dans la langue de la requête.
export async function titleResolverFor(
  request: Request,
  env: Env,
  userId: number | null,
  usage: TitleUsage
): Promise<TitleResolver> {
  const language = await titleLanguageOf(request, env, userId);
  const source = d1TitleSource(request, env, userId, usage);
  return (keys) => resolveTitlesAnyLanguage(keys, language, source, Date.now());
}

// Titres et affiches de `keys` dans la langue de l'app, pour l'affichage de la
// bibliothèque de `userId` : ceux du cache, et au plus
// MAX_FETCHES_PER_REQUEST fiches lues sur TMDB. Le client redemande le reste
// (voir src/core/context/useLocalizedTitles.ts).
export async function readLocalizedTitles(
  request: Request,
  env: Env,
  userId: number,
  keys: TitleKey[]
): Promise<Record<string, LocalizedTitle | null>> {
  const language = await titleLanguageOf(request, env, userId);
  const source = d1TitleSource(request, env, userId, "read");
  return localizedTitles(await resolveTitles(keys, language, source, Date.now()));
}
