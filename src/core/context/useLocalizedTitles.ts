// Charge les titres et affiches de la bibliothèque dans la langue de l'app
// (voir core/lib/localizedTitles.ts) et les garde sur l'appareil, par langue :
// changer de langue, ou rouvrir l'app, affiche tout de suite les titres déjà
// connus, sans repasser par ceux d'une autre langue.
import { useEffect, useReducer } from "react";
import { TITLES_PER_REQUEST, fetchLocalizedTitles } from "../api/titles.ts";
import { mergeTitles, titlesToRequest, type TitleMap } from "../lib/localizedTitles.ts";
import { logWarn } from "../logger.ts";
import { storageGetJSON, storageSetJSON } from "../../shared/lib/storage.ts";

// Effacé à la déconnexion avec le reste de la bibliothèque (accountStorage.ts).
const STORAGE_KEY = "seancy.titles.v1";
// Le serveur ne lit qu'une vingtaine de fiches TMDB par appel, et un nombre
// limité par minute : quand il n'en renvoie plus aucune, on attend avant de
// redemander, puis on laisse la suite à la prochaine ouverture de l'app.
const RETRY_DELAY_MS = 20_000;
const MAX_EMPTY_RESPONSES = 10;

let titlesByLanguage: Record<string, TitleMap> | null = null;

function readTitles(language: string): TitleMap {
  if (!titlesByLanguage) {
    const stored = storageGetJSON<unknown>(STORAGE_KEY, {});
    titlesByLanguage =
      stored && typeof stored === "object" && !Array.isArray(stored)
        ? (stored as Record<string, TitleMap>)
        : {};
  }
  return (titlesByLanguage[language] ??= {});
}

function writeTitles(language: string, titles: TitleMap): void {
  titlesByLanguage = { ...titlesByLanguage, [language]: titles };
  storageSetJSON(STORAGE_KEY, titlesByLanguage);
}

/** Titres de `keys` ("mediaType:id", les plus visibles d'abord) dans
 * `language`. `enabled` : compte connecté et bibliothèque chargée. */
export function useLocalizedTitles(keys: string[], language: string, enabled: boolean): TitleMap {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  // Relancé seulement quand la liste des titres change, pas à chaque note ou
  // épisode coché.
  const signature = keys.join(",");

  useEffect(() => {
    if (!enabled || !signature) {
      return;
    }
    const wanted = signature.split(",");
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let emptyResponses = 0;

    async function load(): Promise<void> {
      while (!cancelled) {
        const missing = titlesToRequest(wanted, readTitles(language), Date.now());
        if (missing.length === 0) {
          return;
        }
        const received = await fetchLocalizedTitles(missing.slice(0, TITLES_PER_REQUEST), language);
        if (cancelled) {
          return;
        }
        if (Object.keys(received).length > 0) {
          emptyResponses = 0;
          writeTitles(language, mergeTitles(readTitles(language), received, wanted, Date.now()));
          refresh();
          continue;
        }
        emptyResponses += 1;
        if (emptyResponses >= MAX_EMPTY_RESPONSES) {
          return;
        }
        await new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RETRY_DELAY_MS);
        });
      }
    }

    load().catch((err) =>
      logWarn("Seancy : titres de la bibliothèque indisponibles dans cette langue.", err)
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [signature, language, enabled]);

  return readTitles(language);
}
