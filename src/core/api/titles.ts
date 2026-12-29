// Titres et affiches TMDB dans la langue de l'app, servis par le Worker depuis
// son cache partagé (voir worker/tmdb-titles.ts).
import { currentTmdbLanguage } from "./tmdbClient.ts";
import type { LocalizedTitle } from "../types/library.ts";

// Même valeur que MAX_TITLE_KEYS dans worker/index.ts : les clés en trop
// seraient ignorées par le serveur.
export const TITLES_PER_REQUEST = 200;

/** Langue TMDB de l'app, à joindre aux écritures de la bibliothèque et aux
 * lectures de titres : le serveur y répond (ou enregistre) dans cette langue. */
export function titleLanguageHeader(
  language = currentTmdbLanguage()
): Record<"x-seancy-tmdb-language", string> {
  return { "x-seancy-tmdb-language": language };
}

/** Titres de `keys` ("mediaType:id") dans `language` ; `null` pour un titre
 * que TMDB ne connaît pas. Ceux que le serveur n'a pas encore pu lire sont
 * absents de la réponse : à redemander. */
export async function fetchLocalizedTitles(
  keys: string[],
  language: string
): Promise<Record<string, LocalizedTitle | null>> {
  const res = await fetch("/api/library/titles", {
    method: "POST",
    headers: { "content-type": "application/json", ...titleLanguageHeader(language) },
    body: JSON.stringify({ keys: keys.slice(0, TITLES_PER_REQUEST) }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const body = (await res.json()) as { titles?: Record<string, LocalizedTitle | null> };
  return body.titles ?? {};
}
