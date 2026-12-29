// Libellés TMDB des titres (`tmdb_title_labels`, migration 0022) : titre
// français, titre original, langue originale et année, partagés entre comptes.
// Lus par le prompt des suggestions IA (ai-suggestions.ts), remplis par lui
// et à chaque fiche TMDB lue pour la bibliothèque (tmdb-titles.ts).
import type { Env } from "./types.ts";
import type { MediaType } from "../src/core/types/tmdb.ts";
import { titleKeyOf, type TitleKey } from "./title-metadata.ts";

// Limite de paramètres liés d'une requête D1 (même valeur que db.ts).
const MAX_BOUND_IDS = 90;
// Le titre du libellé est toujours en français, la langue du prompt.
const LABEL_LANGUAGE = "fr-FR";

export interface TitleLabel {
  title: string | null;
  originalTitle: string | null;
  originalLanguage: string | null;
  releaseYear: number | null;
}

export interface ListedTitle extends TitleLabel {
  mediaType: MediaType;
  tmdbId: number;
}

export interface LabelRow {
  media_type: MediaType;
  tmdb_id: number;
  title: string | null;
  original_title: string | null;
  original_language: string | null;
  release_year: number | null;
}

// Champs d'une fiche TMDB (/movie/<id>, /tv/<id>) repris dans un libellé.
export interface TmdbLabelDetails {
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  original_language?: string;
  release_date?: string;
  first_air_date?: string;
}

export function yearOf(dateStr: string | null | undefined): number | null {
  const year = dateStr ? Number(dateStr.slice(0, 4)) : NaN;
  return Number.isFinite(year) && year > 1800 ? year : null;
}

export function listedFromRow(row: LabelRow): ListedTitle {
  return {
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    title: row.title,
    originalTitle: row.original_title,
    originalLanguage: row.original_language,
    releaseYear: row.release_year,
  };
}

// `language` : langue de la fiche lue. Une fiche dans une autre langue
// remplit le reste sans toucher au titre français (voir COALESCE plus bas).
export function labelFromDetails(
  key: TitleKey,
  data: TmdbLabelDetails,
  language = LABEL_LANGUAGE
): ListedTitle {
  return {
    mediaType: key.mediaType,
    tmdbId: key.id,
    title: language === LABEL_LANGUAGE ? data.title || data.name || null : null,
    originalTitle: data.original_title || data.original_name || null,
    originalLanguage: data.original_language || null,
    releaseYear: yearOf(data.release_date || data.first_air_date),
  };
}

export async function getLabels(
  env: Env,
  keys: Array<{ mediaType: MediaType; tmdbId: number }>
): Promise<Map<string, TitleLabel>> {
  const labels = new Map<string, TitleLabel>();
  const ids = [...new Set(keys.map((key) => key.tmdbId))];
  if (ids.length === 0) {
    return labels;
  }
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += MAX_BOUND_IDS) {
    const chunk = ids.slice(i, i + MAX_BOUND_IDS);
    statements.push(
      env.DB.prepare(
        `SELECT media_type, tmdb_id, title, original_title, original_language, release_year
           FROM tmdb_title_labels WHERE tmdb_id IN (${chunk.map(() => "?").join(", ")})`
      ).bind(...chunk)
    );
  }
  for (const { results } of await env.DB.batch<LabelRow>(statements)) {
    for (const row of results) {
      labels.set(titleKeyOf({ mediaType: row.media_type, id: row.tmdb_id }), listedFromRow(row));
    }
  }
  return labels;
}

export function upsertLabelStatement(
  env: Env,
  title: ListedTitle,
  now: number
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO tmdb_title_labels
         (media_type, tmdb_id, title, original_title, original_language, release_year, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (media_type, tmdb_id) DO UPDATE SET
         title = COALESCE(excluded.title, title),
         original_title = COALESCE(excluded.original_title, original_title),
         original_language = COALESCE(excluded.original_language, original_language),
         release_year = COALESCE(excluded.release_year, release_year),
         updated_at = excluded.updated_at`
  ).bind(
    title.mediaType,
    title.tmdbId,
    title.title,
    title.originalTitle,
    title.originalLanguage,
    title.releaseYear,
    now
  );
}
