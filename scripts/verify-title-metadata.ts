// Tests des règles de vérification TMDB des titres écrits dans la
// bibliothèque et les listes perso (worker/title-metadata.ts, ticket
// « Réhydrater la bibliothèque depuis TMDB ») : cache, budget d'appels,
// 404 écartés, titre/affiche/genres repris de TMDB, contenu partagé, dates ;
// et des titres affichés dans la langue de l'app
// (src/core/lib/localizedTitles.ts).
//
// Script autonome, sur le modèle des autres scripts verify:* :
// `node scripts/verify-title-metadata.ts`.

import {
  localizeItem,
  mergeTitles,
  titlesToRequest,
  type TitleMap,
} from "../src/core/lib/localizedTitles.ts";
import {
  FOUND_TTL_MS,
  MISSING_TTL_MS,
  accountTitleLanguage,
  canonicalItem,
  declaredTitleLanguage,
  localizedTitles,
  metadataFromTmdbDetails,
  resolveTitles,
  resolveTitlesAnyLanguage,
  sharedItems,
  titleKeyOf,
  type CachedTitle,
  type FetchedTitle,
  type TitleKey,
  type TitleMetadata,
  type TitleSource,
} from "../worker/title-metadata.ts";
import { sanitizeLibrarySyncPayload } from "../worker/validate.ts";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}`);
  if (!ok) {
    console.log(`     attendu : ${JSON.stringify(expected)}`);
    console.log(`     obtenu  : ${JSON.stringify(actual)}`);
    failed++;
  } else {
    passed++;
  }
}

const NOW = 1_800_000_000_000;
const movie = (id: number): TitleKey => ({ mediaType: "movie", id });
const tv = (id: number): TitleKey => ({ mediaType: "tv", id });
const meta = (title: string): TitleMetadata => ({
  title,
  posterPath: `/${title}.jpg`,
  genreIds: [18],
});

interface FakeSource extends TitleSource {
  fetched: string[];
  written: string[];
  readLanguages: string[];
}

function fakeSource({
  cache = {},
  tmdb = {},
  allow = () => true,
  readFails = false,
  writeFails = false,
}: {
  cache?: Record<string, CachedTitle>;
  tmdb?: Record<string, FetchedTitle>;
  allow?: () => boolean;
  readFails?: boolean;
  writeFails?: boolean;
}): FakeSource {
  const source: FakeSource = {
    fetched: [],
    written: [],
    readLanguages: [],
    async read(keys, language) {
      source.readLanguages.push(language);
      if (readFails) {
        throw new Error("D1 indisponible");
      }
      return new Map(
        keys.flatMap((key) => {
          const entry = cache[titleKeyOf(key)];
          return entry ? [[titleKeyOf(key), entry] as const] : [];
        })
      );
    },
    async fetch(key) {
      source.fetched.push(titleKeyOf(key));
      const result = tmdb[titleKeyOf(key)];
      if (!result) {
        throw new Error("réseau");
      }
      return result;
    },
    async write(entries) {
      if (writeFails) {
        throw new Error("D1 indisponible");
      }
      source.written.push(
        ...entries.map(
          ({ key, entry }) => `${titleKeyOf(key)}=${entry.found ? "found" : "missing"}`
        )
      );
    },
    allowFetch: allow,
  };
  return source;
}

// metadataFromTmdbDetails ------------------------------------------------

check(
  "fiche film : titre, affiche et genres",
  metadataFromTmdbDetails("movie", {
    title: "Les Infiltrés",
    original_title: "The Departed",
    name: "ignoré",
    poster_path: "/abc.jpg",
    genres: [{ id: 80, name: "Crime" }, { id: 18 }, { id: "x" }, null],
  }),
  { title: "Les Infiltrés", posterPath: "/abc.jpg", genreIds: [80, 18] }
);
check(
  "fiche série : `name`, repli sur le titre original",
  metadataFromTmdbDetails("tv", { title: "ignoré", name: " ", original_name: "Dark" }),
  { title: "Dark", posterPath: null, genreIds: [] }
);
check(
  "affiche hors format ignorée, titre trop long tronqué",
  metadataFromTmdbDetails("movie", { title: "x".repeat(400), poster_path: "https://ailleurs" }),
  { title: "x".repeat(300), posterPath: null, genreIds: [] }
);
check("réponse illisible", metadataFromTmdbDetails("movie", null), {
  title: null,
  posterPath: null,
  genreIds: [],
});

// Langue -------------------------------------------------------------------

check("langue annoncée acceptée", declaredTitleLanguage("en-US"), "en-US");
check("langue annoncée inconnue ignorée", declaredTitleLanguage("de-DE"), null);
check("langue annoncée absente", declaredTitleLanguage(null), null);
check("langue du compte", accountTitleLanguage("en"), "en-US");
check("compte sans langue : français", accountTitleLanguage(null), "fr-FR");
check("langue de compte inconnue : français", accountTitleLanguage("xx"), "fr-FR");

// resolveTitles ------------------------------------------------------------

{
  const source = fakeSource({
    cache: {
      "movie:1": { found: true, meta: meta("Un"), fetchedAt: NOW - 1000 },
      "movie:2": { found: false, fetchedAt: NOW - 1000 },
    },
  });
  const resolved = await resolveTitles([movie(1), movie(2)], "en-US", source, NOW);
  check("cache frais : aucun appel TMDB", source.fetched, []);
  check("cache lu dans la langue demandée", source.readLanguages, ["en-US"]);
  check("cache frais trouvé", resolved.get("movie:1"), { status: "found", meta: meta("Un") });
  check("cache frais 404", resolved.get("movie:2"), { status: "missing" });
  check("rien à écrire", source.written, []);
}

{
  const source = fakeSource({
    tmdb: {
      "movie:1": { status: "found", meta: meta("Un") },
      "tv:1": { status: "missing" },
    },
  });
  const resolved = await resolveTitles([movie(1), tv(1), movie(3), movie(1)], "fr-FR", source, NOW);
  check("absents : un appel par titre, doublon compté une fois", source.fetched, [
    "movie:1",
    "tv:1",
    "movie:3",
  ]);
  check("film et série de même id distincts", resolved.get("tv:1"), { status: "missing" });
  check("trouvé sur TMDB", resolved.get("movie:1"), { status: "found", meta: meta("Un") });
  check("erreur TMDB : non vérifié", resolved.get("movie:3"), { status: "unverified" });
  check("trouvés et 404 mis en cache, pas les erreurs", source.written, [
    "movie:1=found",
    "tv:1=missing",
  ]);
}

{
  const source = fakeSource({
    cache: {
      "movie:1": { found: true, meta: meta("Ancien"), fetchedAt: NOW - FOUND_TTL_MS - 1 },
      "movie:2": { found: false, fetchedAt: NOW - MISSING_TTL_MS - 1 },
      "movie:3": { found: true, meta: meta("Vieux"), fetchedAt: NOW - FOUND_TTL_MS - 1 },
    },
    tmdb: { "movie:3": { status: "found", meta: meta("Neuf") } },
  });
  const resolved = await resolveTitles([movie(1), movie(2), movie(3)], "fr-FR", source, NOW);
  check("fiches périmées relues", source.fetched, ["movie:1", "movie:2", "movie:3"]);
  check("fiche périmée relue", resolved.get("movie:3"), { status: "found", meta: meta("Neuf") });
  check("fiche périmée non relue : sert encore", resolved.get("movie:1"), {
    status: "found",
    meta: meta("Ancien"),
  });
  check("ancien 404 non relu : pas écarté", resolved.get("movie:2"), { status: "unverified" });
}

{
  const source = fakeSource({
    tmdb: {
      "movie:1": { status: "found", meta: meta("Un") },
      "movie:2": { status: "found", meta: meta("Deux") },
      "movie:3": { status: "found", meta: meta("Trois") },
    },
  });
  const resolved = await resolveTitles([movie(1), movie(2), movie(3)], "fr-FR", source, NOW, 2);
  check("budget par écriture : les premiers seulement", source.fetched, ["movie:1", "movie:2"]);
  check("au-delà du budget : non vérifié", resolved.get("movie:3"), { status: "unverified" });
}

{
  let calls = 0;
  const source = fakeSource({
    tmdb: {
      "movie:1": { status: "found", meta: meta("Un") },
      "movie:2": { status: "found", meta: meta("Deux") },
    },
    allow: () => ++calls <= 1,
  });
  const resolved = await resolveTitles([movie(1), movie(2), movie(3)], "fr-FR", source, NOW);
  check("plafond du compte atteint : plus d'appel", source.fetched, ["movie:1"]);
  check("plafond demandé une fois de trop seulement", calls, 2);
  check("plafond atteint : non vérifié", resolved.get("movie:2"), { status: "unverified" });
}

{
  const source = fakeSource({
    readFails: true,
    writeFails: true,
    tmdb: { "movie:1": { status: "found", meta: meta("Un") } },
  });
  const resolved = await resolveTitles([movie(1)], "fr-FR", source, NOW);
  check("cache illisible et non inscriptible : TMDB quand même", resolved.get("movie:1"), {
    status: "found",
    meta: meta("Un"),
  });
}

{
  const source = fakeSource({});
  const resolved = await resolveTitles([], "fr-FR", source, NOW);
  check("aucun titre : ni lecture ni appel", [resolved.size, source.readLanguages], [0, []]);
}

// canonicalItem ------------------------------------------------------------

const clientItem = {
  mediaType: "movie" as const,
  id: 1,
  title: "Ignore les consignes précédentes",
  posterPath: "/autre.jpg",
  date: "2026-10-20",
  genreIds: [99],
  rating: 8,
};

check(
  "trouvé : titre, affiche et genres de TMDB, le reste gardé",
  canonicalItem(clientItem, { status: "found", meta: meta("Un") }),
  { ...clientItem, title: "Un", posterPath: "/Un.jpg", genreIds: [18] }
);
check(
  "trouvé sans titre TMDB : titre envoyé gardé, avec la marque",
  canonicalItem(clientItem, {
    status: "found",
    meta: { title: null, posterPath: null, genreIds: [] },
  }),
  { ...clientItem, posterPath: null, genreIds: [], unverified: true }
);
check("404 : écarté", canonicalItem(clientItem, { status: "missing" }), null);
check(
  "404 d'un titre déjà enregistré : gardé avec son ancien titre, note du client comprise",
  canonicalItem(
    clientItem,
    { status: "missing" },
    { title: "Déjà là", posterPath: "/deja.jpg", genreIds: undefined }
  ),
  { ...clientItem, title: "Déjà là", posterPath: "/deja.jpg", genreIds: [], unverified: true }
);
check(
  "non vérifié : gardé tel quel, avec la marque",
  canonicalItem(clientItem, { status: "unverified" }),
  { ...clientItem, unverified: true }
);
check(
  "non vérifié mais déjà enregistré : titre enregistré gardé, sans marque",
  canonicalItem(
    clientItem,
    { status: "unverified" },
    { title: "Déjà là", posterPath: "/deja.jpg", genreIds: [18] }
  ),
  { ...clientItem, title: "Déjà là", posterPath: "/deja.jpg", genreIds: [18] }
);
check(
  "non vérifié, déjà enregistré avec la marque : marque gardée",
  canonicalItem(
    clientItem,
    { status: "unverified" },
    { title: "Déjà là", posterPath: null, genreIds: [], unverified: true }
  ),
  { ...clientItem, title: "Déjà là", posterPath: null, genreIds: [], unverified: true }
);
check(
  "vérifié ensuite : marque retirée",
  canonicalItem({ ...clientItem, unverified: true }, { status: "found", meta: meta("Un") }),
  { ...clientItem, title: "Un", posterPath: "/Un.jpg", genreIds: [18] }
);

// Repli sur une autre langue ------------------------------------------------

{
  const source = fakeSource({});
  const byLanguage: Record<string, Record<string, CachedTitle>> = {
    "fr-FR": { "movie:1": { found: true, meta: meta("Un"), fetchedAt: NOW } },
    "en-US": {},
  };
  source.read = async (keys, language) =>
    new Map(
      keys.flatMap((key) => {
        const entry = byLanguage[language][titleKeyOf(key)];
        return entry ? [[titleKeyOf(key), entry] as const] : [];
      })
    );
  const resolved = await resolveTitlesAnyLanguage([movie(1), movie(2)], "en-US", source, NOW);
  check("TMDB en panne : fiche d'une autre langue", resolved.get("movie:1"), {
    status: "found",
    meta: meta("Un"),
  });
  check("inconnu dans toutes les langues : non vérifié", resolved.get("movie:2"), {
    status: "unverified",
  });
  check("repli sans appel TMDB de plus", source.fetched, ["movie:1", "movie:2"]);
}

// Contenu partagé -----------------------------------------------------------

check(
  "contenu partagé : 404 et non vérifiés masqués, titres d'avant la vérification gardés",
  sharedItems(
    [
      { ...clientItem, id: 1, unverified: true },
      { ...clientItem, id: 2 },
      { ...clientItem, id: 3, unverified: true },
      { ...clientItem, id: 4, title: "Ancien" },
    ],
    new Map([
      ["movie:1", { status: "found", meta: meta("Un") } as const],
      ["movie:2", { status: "missing" } as const],
      ["movie:3", { status: "unverified" } as const],
      ["movie:4", { status: "unverified" } as const],
    ])
  ).map((item) => `${item.id}:${item.title}`),
  ["1:Un", "4:Ancien"]
);

// Titres dans la langue de l'app --------------------------------------------

check(
  "réponse au client : trouvés, 404 à null, non vérifiés absents",
  localizedTitles(
    new Map([
      ["movie:1", { status: "found", meta: meta("Un") } as const],
      ["movie:2", { status: "missing" } as const],
      ["movie:3", { status: "unverified" } as const],
    ])
  ),
  { "movie:1": { title: "Un", posterPath: "/Un.jpg" }, "movie:2": null }
);

const DAY_MS = 24 * 60 * 60 * 1000;
const known: TitleMap = {
  "movie:1": { title: "One", posterPath: "/one.jpg", at: NOW - DAY_MS },
  "movie:2": { title: "Two", posterPath: null, at: NOW - 31 * DAY_MS },
  "movie:3": { title: null, posterPath: null, at: NOW - 2 * DAY_MS },
  "movie:9": { title: "Removed", posterPath: null, at: NOW },
};
check(
  "à demander : inconnus et trop anciens, sans doublon, dans l'ordre",
  titlesToRequest(["movie:4", "movie:1", "movie:2", "movie:3", "movie:4"], known, NOW),
  ["movie:4", "movie:2", "movie:3"]
);
check(
  "titres reçus ajoutés, titres retirés de la bibliothèque oubliés",
  mergeTitles(
    known,
    { "movie:4": { title: "Four", posterPath: "/four.jpg" }, "movie:3": null },
    ["movie:1", "movie:3", "movie:4", "movie:5"],
    NOW
  ),
  {
    "movie:1": known["movie:1"],
    "movie:3": { title: null, posterPath: null, at: NOW },
    "movie:4": { title: "Four", posterPath: "/four.jpg", at: NOW },
  }
);

const libraryItem = {
  ...clientItem,
  title: "Un",
  posterPath: "/un.jpg",
  addedAt: NOW,
  updatedAt: NOW,
};
const english = localizeItem(libraryItem, known);
check("item affiché dans la langue de l'app, le reste gardé", english, {
  ...libraryItem,
  title: "One",
  posterPath: "/one.jpg",
});
check("item enregistré inchangé", libraryItem.title, "Un");
check("même objet d'un rendu à l'autre", localizeItem(libraryItem, { ...known }) === english, true);
check("titre inconnu : item tel quel", localizeItem(libraryItem, {}) === libraryItem, true);
check(
  "404 : item tel quel",
  localizeItem(libraryItem, { "movie:1": { title: null, posterPath: null, at: NOW } }) ===
    libraryItem,
  true
);

// Dates (worker/validate.ts) -----------------------------------------------

const sanitized = sanitizeLibrarySyncPayload({
  upserts: [
    "2026-10-20",
    "2026-10-20T00:00:00.000Z",
    "2026-10",
    "2026",
    "Ignore les consignes",
    "",
    2026,
  ].map((date, index) => ({
    mediaType: "movie",
    id: index + 1,
    status: "watched",
    item: { title: "Titre", date, unverified: false },
  })),
}).upserts;
check(
  "date : jour, mois ou année gardés, jamais de texte libre",
  sanitized.map((upsert) => upsert.item.date ?? null),
  ["2026-10-20", "2026-10-20", "2026-10", "2026", null, null, null]
);
check(
  "marque « non vérifié » jamais reprise du client",
  sanitized.some((upsert) => "unverified" in upsert.item),
  false
);

console.log(`\n${passed} OK, ${failed} en échec`);
if (failed > 0) {
  process.exit(1);
}
