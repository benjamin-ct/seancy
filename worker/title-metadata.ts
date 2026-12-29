// Métadonnées des titres de la bibliothèque et des listes perso venues de
// TMDB plutôt que du client (ticket « Réhydrater la bibliothèque depuis
// TMDB ») : à l'écriture, le titre, l'affiche et les genres poussés par le
// client sont remplacés par ceux de la fiche TMDB, et un identifiant que TMDB
// ne connaît pas est écarté. Les fiches sont gardées dans un cache D1 partagé
// entre comptes (`tmdb_titles`, migration 0026) : un titre n'a rien de
// personnel, et la plupart des écritures (un titre coché, une liste déjà
// vérifiée qu'on réordonne) ne coûtent ainsi aucun appel TMDB.
//
// À la lecture, le même cache donne les titres dans la langue de l'app
// (localizedTitles) et le contenu partagé (profil et listes publics, fil des
// abonnements), où un item jamais vérifié n'apparaît pas (sharedItems).
//
// Ce module ne fait que les règles (fraîcheur, budget d'appels, application
// au titre) : D1 et TMDB sont injectés par worker/tmdb-titles.ts, pour rester
// testable sous node (scripts/verify-title-metadata.ts).

import type { LocalizedTitle } from "../src/core/types/library.ts";
import type { MediaTypeStr } from "./validate.ts";

export interface TitleKey {
  mediaType: MediaTypeStr;
  id: number;
}

export interface TitleMetadata {
  title: string | null;
  posterPath: string | null;
  genreIds: number[];
}

// Entrée du cache : fiche trouvée, ou 404 de TMDB (gardé aussi, pour qu'un
// identifiant inexistant renvoyé en boucle ne coûte pas un appel à chaque
// fois).
export type CachedTitle =
  { found: true; meta: TitleMetadata; fetchedAt: number } | { found: false; fetchedAt: number };

export type FetchedTitle =
  { status: "found"; meta: TitleMetadata } | { status: "missing" } | { status: "error" };

// `unverified` : ni en cache ni vérifiable maintenant (budget d'appels
// épuisé, TMDB en panne) — un nouveau titre garde alors ce qu'a envoyé le
// client, nettoyé par worker/validate.ts, et porte la marque `unverified`
// (voir canonicalItem). Une écriture n'échoue jamais à cause de TMDB : le client ne
// la renverrait pas (voir LibraryContext).
export type TitleResolution =
  { status: "found"; meta: TitleMetadata } | { status: "missing" } | { status: "unverified" };

// Ce que reçoivent les écritures (worker/index.ts, replaceLibraryForUser) et
// les lectures partagées (getPublicProfile...) : un résolveur déjà lié à la
// langue et au compte de la requête (voir titleResolverFor dans
// worker/tmdb-titles.ts).
export type TitleResolver = (keys: TitleKey[]) => Promise<Map<string, TitleResolution>>;

export interface TitleSource {
  read(keys: TitleKey[], language: string): Promise<Map<string, CachedTitle>>;
  fetch(key: TitleKey, language: string): Promise<FetchedTitle>;
  write(entries: Array<{ key: TitleKey; entry: CachedTitle }>, language: string): Promise<void>;
  // Appelé avant chaque appel TMDB : `false` arrête les appels de cette
  // requête (plafond par compte ou IP, voir worker/tmdb-titles.ts).
  allowFetch(): boolean;
}

// Une fiche TMDB change rarement (nouvelle affiche, titre traduit) : on la
// relit au bout d'un mois, quand une requête la touche. Un 404 est relu dès
// le lendemain, au cas où.
export const FOUND_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MISSING_TTL_MS = 24 * 60 * 60 * 1000;
// Appels TMDB par requête, sous les 50 sous-requêtes permises par
// invocation en plan Workers Free. Un usage normal n'en demande qu'une
// poignée (un titre coché, un titre ajouté à une liste) ; au-delà (vieille
// liste jamais vérifiée), le reste est vérifié aux requêtes suivantes.
export const MAX_FETCHES_PER_REQUEST = 20;

// Langues TMDB des titres, comme côté client (TMDB_LANGUAGE_BY_LOCALE dans
// src/core/api/tmdbClient.ts) : le cache est tenu par langue, le titre et
// l'affiche dépendant de la langue de l'interface.
const TMDB_LANGUAGE_BY_LOCALE: Record<string, string> = { fr: "fr-FR", en: "en-US" };
const DEFAULT_TMDB_LANGUAGE = "fr-FR";
const TMDB_LANGUAGES = new Set(Object.values(TMDB_LANGUAGE_BY_LOCALE));

// Langue de l'écriture : celle que le client annonce (en-tête, seulement une
// des langues de l'app)...
export function declaredTitleLanguage(value: string | null): string | null {
  return value && TMDB_LANGUAGES.has(value) ? value : null;
}

// ...sinon celle du compte (users.locale), sinon le français.
export function accountTitleLanguage(locale: string | null): string {
  return (locale && TMDB_LANGUAGE_BY_LOCALE[locale]) || DEFAULT_TMDB_LANGUAGE;
}

export function titleKeyOf(key: TitleKey): string {
  return `${key.mediaType}:${key.id}`;
}

export function isFresh(entry: CachedTitle, now: number): boolean {
  return now - entry.fetchedAt < (entry.found ? FOUND_TTL_MS : MISSING_TTL_MS);
}

const MAX_TITLE_LENGTH = 300;
const MAX_POSTER_PATH_LENGTH = 200;
const MAX_GENRES = 20;

interface TmdbDetails {
  title?: unknown;
  name?: unknown;
  original_title?: unknown;
  original_name?: unknown;
  poster_path?: unknown;
  genres?: unknown;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

// Fiche TMDB (/movie/<id> ou /tv/<id>) → ce que stocke un item. Mêmes
// bornes que worker/validate.ts (sanitizeItem) pour un item envoyé par le
// client.
export function metadataFromTmdbDetails(mediaType: MediaTypeStr, data: unknown): TitleMetadata {
  const details = (data && typeof data === "object" ? data : {}) as TmdbDetails;
  const title =
    mediaType === "movie"
      ? (nonEmptyString(details.title) ?? nonEmptyString(details.original_title))
      : (nonEmptyString(details.name) ?? nonEmptyString(details.original_name));
  const posterPath =
    typeof details.poster_path === "string" &&
    details.poster_path.startsWith("/") &&
    details.poster_path.length <= MAX_POSTER_PATH_LENGTH
      ? details.poster_path
      : null;
  const genreIds = Array.isArray(details.genres)
    ? details.genres
        .map((genre) => Number((genre as { id?: unknown } | null)?.id))
        .filter((id) => Number.isInteger(id) && id > 0)
        .slice(0, MAX_GENRES)
    : [];
  return { title: title ? title.slice(0, MAX_TITLE_LENGTH) : null, posterPath, genreIds };
}

// Fiches de `keys` (doublons ignorés) : le cache d'abord, puis TMDB pour les
// titres absents ou périmés, dans la limite de `maxFetches` appels et dans
// l'ordre de `keys` (l'appelant y met d'abord ce qui compte le plus). Une
// fiche périmée qu'on n'a pas pu relire sert encore : elle vient toujours de
// TMDB. Ne lève pas : un cache illisible ou impossible à écrire fait juste
// passer par TMDB, ou laisser l'item tel quel.
export async function resolveTitles(
  keys: TitleKey[],
  language: string,
  source: TitleSource,
  now: number,
  maxFetches = MAX_FETCHES_PER_REQUEST
): Promise<Map<string, TitleResolution>> {
  const unique = new Map<string, TitleKey>();
  for (const key of keys) {
    unique.set(titleKeyOf(key), { mediaType: key.mediaType, id: key.id });
  }
  const resolutions = new Map<string, TitleResolution>();
  if (unique.size === 0) {
    return resolutions;
  }
  const cached = await source.read([...unique.values()], language).catch(() => new Map());

  const toFetch: TitleKey[] = [];
  let canFetch = maxFetches > 0;
  for (const [k, key] of unique) {
    const entry = cached.get(k) as CachedTitle | undefined;
    if (entry && isFresh(entry, now)) {
      resolutions.set(
        k,
        entry.found ? { status: "found", meta: entry.meta } : { status: "missing" }
      );
    } else if (canFetch) {
      canFetch = source.allowFetch();
      if (canFetch) {
        toFetch.push(key);
        canFetch = toFetch.length < maxFetches;
      }
    }
  }

  const fetched = await Promise.all(
    toFetch.map(async (key) => ({
      key,
      result: await source.fetch(key, language).catch((): FetchedTitle => ({ status: "error" })),
    }))
  );
  const writes: Array<{ key: TitleKey; entry: CachedTitle }> = [];
  for (const { key, result } of fetched) {
    if (result.status === "found") {
      resolutions.set(titleKeyOf(key), { status: "found", meta: result.meta });
      writes.push({ key, entry: { found: true, meta: result.meta, fetchedAt: now } });
    } else if (result.status === "missing") {
      resolutions.set(titleKeyOf(key), { status: "missing" });
      writes.push({ key, entry: { found: false, fetchedAt: now } });
    }
  }
  if (writes.length > 0) {
    await source.write(writes, language).catch(() => undefined);
  }

  for (const k of unique.keys()) {
    if (resolutions.has(k)) {
      continue;
    }
    // Pas relu (budget, erreur TMDB) : une fiche trouvée, même périmée, sert
    // encore. Un ancien 404 ne suffit pas à écarter un titre.
    const stale = cached.get(k) as CachedTitle | undefined;
    resolutions.set(
      k,
      stale?.found ? { status: "found", meta: stale.meta } : { status: "unverified" }
    );
  }
  return resolutions;
}

// Comme resolveTitles, avec repli sur une fiche déjà en cache dans une autre
// langue de l'app : elle vient toujours de TMDB, ce qui suffit pour savoir que
// le titre existe et pour ne pas garder celui du client. Aucun appel TMDB de
// plus pour ce repli.
export async function resolveTitlesAnyLanguage(
  keys: TitleKey[],
  language: string,
  source: TitleSource,
  now: number
): Promise<Map<string, TitleResolution>> {
  const resolutions = await resolveTitles(keys, language, source, now);
  for (const other of TMDB_LANGUAGES) {
    const left = keys.filter((key) => resolutions.get(titleKeyOf(key))?.status === "unverified");
    if (other === language || left.length === 0) {
      continue;
    }
    for (const [k, resolution] of await resolveTitles(left, other, source, now, 0)) {
      resolutions.set(k, resolution);
    }
  }
  return resolutions;
}

export interface TitleFields {
  mediaType: MediaTypeStr;
  id: number;
  title: string;
  posterPath: string | null;
  genreIds?: number[];
  // Posé par le serveur seulement (worker/validate.ts retire celui qu'enverrait
  // un client) : titre écrit sans avoir pu être vérifié auprès de TMDB.
  // Absent des items d'avant la vérification.
  unverified?: boolean;
}

// Item à écrire d'après la fiche TMDB : titre, affiche et genres de TMDB.
//
// Sans fiche, un titre que le compte avait déjà (`stored`) garde ceux qui sont
// enregistrés, jamais ceux du client. Une note ou un tri ne fait donc pas
// disparaître un titre d'une liste ou d'un historique existant, même si TMDB a
// retiré ou fusionné sa fiche, et ne marque pas `unverified` un titre d'avant
// la vérification (il sortirait du contenu partagé). Un nouveau titre est
// écarté (`null`) si TMDB ne le connaît pas, ou enregistré avec la marque si
// TMDB n'a pas pu répondre.
//
// La date n'est pas reprise : l'item stocke la date de sortie en salle de la
// région de l'utilisateur quand elle est connue (voir DetailPage), différente
// de la date TMDB mondiale ; worker/validate.ts n'accepte que des dates.
export function canonicalItem<T extends TitleFields>(
  item: T,
  resolution: TitleResolution | undefined,
  stored?: Pick<TitleFields, "title" | "posterPath" | "genreIds" | "unverified">
): T | null {
  if (resolution?.status !== "found") {
    const missing = resolution?.status === "missing";
    if (stored) {
      return {
        ...item,
        title: stored.title,
        posterPath: stored.posterPath,
        genreIds: stored.genreIds ?? [],
        unverified: missing || stored.unverified ? true : undefined,
      };
    }
    return missing ? null : { ...item, unverified: true };
  }
  const { meta } = resolution;
  return {
    ...item,
    title: meta.title ?? item.title,
    posterPath: meta.posterPath,
    genreIds: meta.genreIds,
    unverified: meta.title === null ? true : undefined,
  };
}

// Items d'un contenu vu par d'autres (profil et listes partagés, fil des
// abonnements) : ceux de TMDB, sans les titres que TMDB ne connaît pas ni ceux
// écrits sans vérification. Un item d'avant la vérification (sans marque) et
// pas encore vérifié reste affiché : les profils et listes déjà partagés ne se
// vident pas, et chaque lecture en vérifie une partie.
export function sharedItems<T extends TitleFields>(
  items: T[],
  resolutions: Map<string, TitleResolution>
): T[] {
  return items.flatMap((item) => {
    const resolution = resolutions.get(titleKeyOf(item));
    if (resolution?.status === "missing") {
      return [];
    }
    const shared = resolution?.status === "found" ? canonicalItem(item, resolution) : item;
    return shared && !shared.unverified ? [shared] : [];
  });
}

// Réponse de POST /api/library/titles : titre et affiche de chaque fiche
// trouvée, `null` si TMDB n'en a pas (le client garde le titre enregistré). Un
// titre pas encore vérifié n'y est pas : le client le redemande.
export function localizedTitles(
  resolutions: Map<string, TitleResolution>
): Record<string, LocalizedTitle | null> {
  const titles: Record<string, LocalizedTitle | null> = {};
  for (const [key, resolution] of resolutions) {
    if (resolution.status === "unverified") {
      continue;
    }
    titles[key] =
      resolution.status === "found" && resolution.meta.title !== null
        ? { title: resolution.meta.title, posterPath: resolution.meta.posterPath }
        : null;
  }
  return titles;
}
