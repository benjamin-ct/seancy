// Titres et affiches de la bibliothèque dans la langue de l'app. Un item est
// enregistré avec le titre de la langue dans laquelle il a été ajouté : à
// l'affichage, on lui applique la fiche de la langue active, sans toucher à
// l'item lui-même (ni donc à ce qui est synchronisé avec le compte).
//
// Logique pure, testée par scripts/verify-title-metadata.ts ; le chargement
// est dans core/context/useLocalizedTitles.ts.
import type { LibraryItem, LocalizedTitle } from "../types/library.ts";

/** `title` à `null` : TMDB ne connaît pas ce titre, on garde celui de l'item.
 * `at` : date de lecture (ms). */
export interface StoredTitle {
  title: string | null;
  posterPath: string | null;
  at: number;
}

/** Titres connus dans une langue, par clé "mediaType:id". */
export type TitleMap = Record<string, StoredTitle>;

// Mêmes durées que le cache du serveur (worker/title-metadata.ts).
const FOUND_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 24 * 60 * 60 * 1000;

/** Clés à demander au serveur : titres inconnus dans cette langue ou lus il y
 * a trop longtemps, sans doublon et dans l'ordre de `keys`. */
export function titlesToRequest(keys: string[], titles: TitleMap, now: number): string[] {
  return [...new Set(keys)].filter((key) => {
    const known = titles[key];
    return !known || now - known.at >= (known.title === null ? MISSING_TTL_MS : FOUND_TTL_MS);
  });
}

/** Ajoute les titres reçus, et oublie ceux qui ne sont plus dans `keys` (titre
 * retiré de la bibliothèque) pour que le stockage local ne grossisse pas. */
export function mergeTitles(
  titles: TitleMap,
  received: Record<string, LocalizedTitle | null>,
  keys: string[],
  now: number
): TitleMap {
  const merged: TitleMap = {};
  for (const key of new Set(keys)) {
    if (key in received) {
      const title = received[key];
      merged[key] = {
        title: title?.title ?? null,
        posterPath: title?.posterPath ?? null,
        at: now,
      };
    } else if (titles[key]) {
      merged[key] = titles[key];
    }
  }
  return merged;
}

// Même objet d'un rendu à l'autre pour un même item et une même fiche : les
// cartes (MediaCard, voir shared/lib/libraryItem.ts) sont mémoïsées par
// identité de l'item, une copie neuve à chaque rendu re-rendrait la grille.
const localized = new WeakMap<LibraryItem, { from: StoredTitle; item: LibraryItem }>();

export function localizeItem(item: LibraryItem, titles: TitleMap): LibraryItem {
  const known = titles[`${item.mediaType}:${item.id}`];
  if (
    !known ||
    known.title === null ||
    (known.title === item.title && known.posterPath === item.posterPath)
  ) {
    return item;
  }
  const cached = localized.get(item);
  if (cached?.from === known) {
    return cached.item;
  }
  const next = { ...item, title: known.title, posterPath: known.posterPath };
  localized.set(item, { from: known, item: next });
  return next;
}
