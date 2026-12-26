// Tests des intégrations Jellyfin / Radarr / Sonarr (src/core/integrations/) :
// adresse saisie, plan d'import, et clients HTTP contre de faux serveurs locaux.
// Script autonome (pas de framework de test dans ce repo), comme les autres
// scripts verify:*.

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { addToArr, getArrStatus, loadArrChoices } from "../src/core/integrations/arr.ts";
import { isSeriesComplete, planImport } from "../src/core/integrations/importPlan.ts";
import {
  connectJellyfin,
  jellyfinItemUrl,
  listJellyfinTitles,
  listPlayedEpisodes,
  markJellyfinPlayed,
} from "../src/core/integrations/jellyfin.ts";
import { errorKind } from "../src/core/integrations/request.ts";
import { parseServerUrl } from "../src/core/integrations/serverUrl.ts";
import type { LibraryItem } from "../src/core/types/library.ts";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}`);
  if (ok) {
    passed++;
    return;
  }
  failed++;
  console.log(`     attendu: ${JSON.stringify(expected)}`);
  console.log(`     obtenu : ${JSON.stringify(actual)}`);
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "aucune erreur";
  } catch (err) {
    return errorKind(err);
  }
}

// Adresse du serveur ------------------------------------------------------

for (const [raw, expected] of [
  ["jellyfin.exemple.fr", "https://jellyfin.exemple.fr"],
  ["https://exemple.fr/jellyfin/", "https://exemple.fr/jellyfin"],
  ["https://exemple.fr/web/index.html#/home", "https://exemple.fr"],
  ["https://exemple.fr/jellyfin/web/", "https://exemple.fr/jellyfin"],
  ["192.168.1.10:8096", "http://192.168.1.10:8096"],
  ["http://nas.local:7878", "http://nas.local:7878"],
  ["http://100.101.102.103:8989", "http://100.101.102.103:8989"],
  ["localhost:8096", "http://localhost:8096"],
  ["http://exemple.fr", "needs-https"],
  ["http://nas:8096", "needs-https"],
  ["http://172.32.0.1", "needs-https"],
  ["http://192.168.1.10.exemple.fr", "needs-https"],
  ["javascript:alert(1)", "invalid"],
  ["ftp://192.168.1.10", "invalid"],
  ["https://moi:secret@exemple.fr", "invalid"],
  ["", "invalid"],
] as const) {
  const result = parseServerUrl(raw);
  check(`adresse « ${raw} »`, result.ok ? result.url : result.reason, expected);
}

// Plan d'import -----------------------------------------------------------

function item(mediaType: "movie" | "tv", id: number, watchedEpisodes?: string[]): LibraryItem {
  return {
    id,
    mediaType,
    title: "",
    posterPath: null,
    addedAt: 0,
    updatedAt: 0,
    watchedEpisodes,
  };
}

function movie(itemId: string, tmdbId: number, played: boolean, lastPlayedAt: number | null) {
  return { itemId, mediaType: "movie" as const, tmdbId, played, lastPlayedAt };
}

const show = {
  itemId: "s1",
  mediaType: "tv" as const,
  tmdbId: 50,
  played: true,
  lastPlayedAt: null,
};
const watchedEpisode = (episodeNumber: number, lastPlayedAt: number) => ({
  seriesItemId: "s1",
  seasonNumber: 1,
  episodeNumber,
  lastPlayedAt,
});

check(
  "films : seuls les vus absents de « Déjà vu », doublons réunis",
  planImport(
    [
      movie("a", 1, true, 10),
      movie("a4k", 1, true, 20),
      movie("b", 2, false, null),
      movie("c", 3, true, 5),
    ],
    [],
    { watched: [item("movie", 3)], watchlist: [item("movie", 1)] }
  ),
  [{ mediaType: "movie", tmdbId: 1, watchedAt: 20, episodes: [] }]
);
check(
  "série : seuls les épisodes pas encore cochés",
  planImport([show], [watchedEpisode(1, 10), watchedEpisode(2, 30), watchedEpisode(3, 20)], {
    watched: [],
    watchlist: [item("tv", 50, ["1-1"])],
  }),
  [
    {
      mediaType: "tv",
      tmdbId: 50,
      watchedAt: 30,
      episodes: [
        { seasonNumber: 1, episodeNumber: 2 },
        { seasonNumber: 1, episodeNumber: 3 },
      ],
    },
  ]
);
check(
  "série déjà à jour : rien à importer",
  planImport([show], [watchedEpisode(1, 10)], {
    watched: [item("tv", 50, ["1-1"])],
    watchlist: [],
  }),
  []
);

const seasons = [
  { id: 1, season_number: 0, episode_count: 4 },
  { id: 2, season_number: 1, episode_count: 2 },
  { id: 3, season_number: 2, episode_count: 3 },
];
const lastAired = { season_number: 2, episode_number: 1 };
check(
  "série complète : épisodes spéciaux et à venir ignorés",
  isSeriesComplete(["1-1", "1-2", "2-1"], seasons, lastAired),
  true
);
check("série incomplète : une saison manque", isSeriesComplete(["2-1"], seasons, lastAired), false);
check("série sans épisode diffusé", isSeriesComplete([], seasons, null), false);

// Faux serveurs -----------------------------------------------------------

interface Call {
  method: string;
  url: URL;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

/** `undefined` : 404. Un nombre : ce statut, sans corps. */
type Handler = (call: Call) => unknown;

async function withServer(
  handler: Handler,
  run: (url: string, calls: Call[]) => Promise<void>
): Promise<void> {
  const calls: Call[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const call: Call = {
        method: req.method ?? "",
        url: new URL(req.url ?? "/", "http://test"),
        headers: req.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      };
      calls.push(call);
      const answer = handler(call);
      if (answer === undefined || typeof answer === "number") {
        res.writeHead(typeof answer === "number" ? answer : 404).end();
        return;
      }
      res.end(typeof answer === "string" ? answer : JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

await withServer(
  ({ url, method, body }) => {
    switch (url.pathname) {
      case "/System/Info/Public":
        return { Id: "srv", ServerName: "Salon", Version: "10.10.0" };
      case "/Users/AuthenticateByName":
        return body.Pw === "bon"
          ? { AccessToken: "jeton", User: { Id: "u1", Name: "Léa" }, ServerId: "srv" }
          : 401;
      case "/Items": {
        if (url.searchParams.get("includeItemTypes") === "Episode") {
          return {
            Items: [
              { SeriesId: "s1", ParentIndexNumber: 1, IndexNumber: 1, IndexNumberEnd: 2 },
              { SeriesId: "s1", ParentIndexNumber: 0, IndexNumber: 1 },
              { SeriesId: "s1", ParentIndexNumber: 1 },
            ],
          };
        }
        // Deux pages : 1000 films, puis une série et un titre sans TMDB.
        return url.searchParams.get("startIndex") === "0"
          ? {
              Items: Array.from({ length: 1000 }, (_, i) => ({
                Id: `m${i}`,
                Type: "Movie",
                ProviderIds: { Tmdb: String(i + 1) },
                UserData: { Played: i === 0, LastPlayedDate: "2026-01-02T00:00:00Z" },
              })),
            }
          : {
              Items: [
                { Id: "s1", Type: "Series", ProviderIds: { tmdb: "50" } },
                { Id: "x", Type: "Movie", ProviderIds: { Imdb: "tt1" } },
              ],
            };
      }
      case "/Users/u1/PlayedItems/m0":
        return method === "POST" ? { Played: true } : undefined;
      default:
        return undefined;
    }
  },
  async (url, calls) => {
    check(
      "Jellyfin : mauvais mot de passe",
      await failure(connectJellyfin(url, "lea", "faux", "appareil")),
      "unauthorized"
    );
    const connection = await connectJellyfin(url, "lea", "bon", "appareil");
    check(
      "Jellyfin : connexion",
      [connection.token, connection.userId, connection.userName, connection.serverName],
      ["jeton", "u1", "Léa", "Salon"]
    );
    check(
      "Jellyfin : mot de passe jamais gardé",
      JSON.stringify(connection).includes("bon"),
      false
    );

    const titles = await listJellyfinTitles(connection);
    check("Jellyfin : toutes les pages lues, sans TMDB ignoré", titles.length, 1001);
    check("Jellyfin : film vu avec sa date", titles[0], {
      itemId: "m0",
      mediaType: "movie",
      tmdbId: 1,
      played: true,
      lastPlayedAt: Date.UTC(2026, 0, 2),
    });
    check("Jellyfin : série reconnue", [titles[1000].mediaType, titles[1000].tmdbId], ["tv", 50]);
    check(
      "Jellyfin : jeton en en-tête, jamais dans l'adresse",
      calls
        .filter((call) => call.url.pathname === "/Items")
        .every(
          (call) =>
            call.headers.authorization?.includes('Token="jeton"') &&
            !call.url.search.includes("jeton")
        ),
      true
    );
    check(
      "Jellyfin : épisode double déplié, spéciaux et sans numéro ignorés",
      (await listPlayedEpisodes(connection)).map((ep) => `${ep.seasonNumber}-${ep.episodeNumber}`),
      ["1-1", "1-2"]
    );
    check(
      "Jellyfin : marquer vu, repli sur l'ancienne adresse",
      await failure(markJellyfinPlayed(connection, "m0")),
      "aucune erreur"
    );
    check(
      "Jellyfin : lien vers le titre",
      jellyfinItemUrl(connection, "m0"),
      `${url}/web/#/details?id=m0&serverId=srv`
    );
  }
);

function arrServer(appName: string, version: string): Handler {
  return ({ url, method, headers, body }) => {
    if (headers["x-api-key"] !== "cle") {
      return 401;
    }
    switch (`${method} ${url.pathname}`) {
      case "GET /api/v3/system/status":
        return { appName, version };
      case "GET /api/v3/qualityprofile":
        return [{ id: 4, name: "HD-1080p" }];
      case "GET /api/v3/rootfolder":
        return [{ id: 1, path: "/films" }];
      case "GET /api/v3/movie":
        // Ignore le filtre, comme le ferait une version qui ne le connaît pas.
        return [{ tmdbId: 1, monitored: true, hasFile: true }];
      case "GET /api/v3/series":
        return [
          {
            tvdbId: 81189,
            monitored: true,
            statistics: { episodeFileCount: 3, episodeCount: 10 },
          },
        ];
      case "GET /api/v3/movie/lookup":
        return [{ title: "Inception", tmdbId: 27205, images: [] }];
      case "GET /api/v3/series/lookup":
        return [{ title: "Dark", tvdbId: 334824, seasons: [] }];
      case "POST /api/v3/movie":
      case "POST /api/v3/series":
        return body;
      default:
        return undefined;
    }
  };
}

const choices = {
  apiKey: "cle",
  qualityProfileId: 4,
  rootFolderPath: "/films",
  searchOnAdd: true,
  monitor: "all" as const,
};

await withServer(arrServer("Radarr", "5.14.0.9383"), async (url, calls) => {
  check(
    "Radarr : clé refusée",
    await failure(loadArrChoices("radarr", { url, apiKey: "non" })),
    "unauthorized"
  );
  check("Radarr : profils et dossiers", await loadArrChoices("radarr", { url, apiKey: "cle" }), {
    qualityProfiles: [{ id: 4, name: "HD-1080p" }],
    rootFolders: ["/films"],
  });
  check(
    "Radarr relié à la place de Sonarr",
    await failure(loadArrChoices("sonarr", { url, apiKey: "cle" })),
    "unsupported"
  );
  const connection = { ...choices, url };
  check("Radarr : film téléchargé", await getArrStatus("radarr", connection, 1), {
    monitored: true,
    files: 1,
    total: 1,
  });
  check("Radarr : film absent", await getArrStatus("radarr", connection, 27205), null);
  check("Radarr : ajout", await addToArr("radarr", connection, 27205), {
    monitored: true,
    files: 0,
    total: 1,
  });
  check("Radarr : corps de l'ajout", calls.at(-1)?.body, {
    title: "Inception",
    tmdbId: 27205,
    images: [],
    qualityProfileId: 4,
    rootFolderPath: "/films",
    monitored: true,
    minimumAvailability: "released",
    addOptions: { searchForMovie: true },
  });
  check(
    "Radarr : film inconnu, rien d'ajouté",
    [await failure(addToArr("radarr", connection, 999)), calls.at(-1)?.method],
    ["failed", "GET"]
  );
});

await withServer(arrServer("Sonarr", "4.0.11.2680"), async (url, calls) => {
  const connection = { ...choices, url };
  check("Sonarr : épisodes téléchargés", await getArrStatus("sonarr", connection, 81189), {
    monitored: true,
    files: 3,
    total: 10,
  });
  await addToArr("sonarr", { ...connection, monitor: "none" }, 334824);
  check(
    "Sonarr : sans suivi, aucune recherche lancée",
    [calls.at(-1)?.body.monitored, calls.at(-1)?.body.addOptions],
    [false, { monitor: "none", searchForMissingEpisodes: false }]
  );
});

await withServer(arrServer("Sonarr", "3.0.10.1567"), async (url) => {
  check(
    "Sonarr 3 refusé",
    await failure(loadArrChoices("sonarr", { url, apiKey: "cle" })),
    "unsupported"
  );
});

await withServer(
  () => "<!doctype html><title>Connexion</title>",
  async (url) => {
    check(
      "page HTML à la place de l'API",
      await failure(loadArrChoices("radarr", { url, apiKey: "cle" })),
      "unsupported"
    );
  }
);
check(
  "serveur éteint",
  await failure(connectJellyfin("http://127.0.0.1:1", "a", "b", "c")),
  "unreachable"
);

console.log(`\n${passed} OK, ${failed} échec(s)`);
if (failed > 0) {
  process.exit(1);
}
