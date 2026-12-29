// Tests des intégrations Jellyfin / Seerr / Radarr / Sonarr
// (src/core/integrations/, worker/seerr.ts) : adresse saisie, plan d'import,
// synchronisation avec le compte, chiffrement (worker/secret-box.ts), clés
// masquées dans les journaux (src/core/lib/redact.ts), et clients HTTP contre
// de faux serveurs locaux.
// Script autonome (pas de framework de test dans ce repo), comme les autres
// scripts verify:*.

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { addToArr, getArrStatus, loadArrChoices } from "../src/core/integrations/arr.ts";
import {
  cleanConnection,
  cleanIntegrations,
  mergeAccount,
  requestTarget,
  type ArrConnection,
} from "../src/core/integrations/connections.ts";
import {
  isSeriesComplete,
  latestPlayedAt,
  planImport,
} from "../src/core/integrations/importPlan.ts";
import {
  connectJellyfin,
  jellyfinItemUrl,
  listJellyfinTitles,
  listPlayedEpisodes,
  listPlayedSince,
  markJellyfinPlayed,
} from "../src/core/integrations/jellyfin.ts";
import { errorKind } from "../src/core/integrations/request.ts";
import { parsePublicServerUrl, parseServerUrl } from "../src/core/integrations/serverUrl.ts";
import { redactError, redactEvent, redactText } from "../src/core/lib/redact.ts";
import type { LibraryItem } from "../src/core/types/library.ts";
import { seal, unseal, usableSecret } from "../worker/secret-box.ts";
import {
  checkSeerr,
  getSeerrStatus,
  listSeerrUsers,
  requestOnSeerr,
  SeerrError,
} from "../worker/seerr.ts";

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
    return err instanceof SeerrError ? err.kind : errorKind(err);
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

for (const [raw, expected] of [
  ["seerr.exemple.fr", "https://seerr.exemple.fr"],
  ["https://exemple.fr:8443/seerr/", "https://exemple.fr:8443/seerr"],
  ["http://seerr.exemple.fr", "not-public"],
  ["192.168.1.10:5055", "not-public"],
  ["https://8.8.8.8", "not-public"],
  ["https://0x7f000001", "not-public"],
  ["https://[::1]", "not-public"],
  ["https://localhost", "not-public"],
  ["nas.local:5055", "not-public"],
  ["https://seerr.internal", "not-public"],
  ["https://seerr.exemple.local.", "not-public"],
  ["https://moi:secret@exemple.fr", "invalid"],
  ["", "invalid"],
] as const) {
  const result = parsePublicServerUrl(raw);
  check(`adresse de Seerr « ${raw} »`, result.ok ? result.url : result.reason, expected);
}

// Journaux ----------------------------------------------------------------

for (const [raw, expected] of [
  ['corps {"url":"https://a.fr","apiKey":"abc123"}', "abc123"],
  ['corps {\\"apiKey\\":\\"abc123\\",\\"x\\":1}', "abc123"],
  ["GET https://a.fr/movie?api_key=abc123&page=2", "abc123"],
  ["X-Api-Key: abc123", "abc123"],
  ['Authorization: MediaBrowser Client="Seancy", Token="abc123"', "abc123"],
  ["Authorization: Bearer abc123", "abc123"],
  ["{ AccessToken: 'abc123' }", "abc123"],
  ["password=abc123", "abc123"],
  ["https://moi:abc123@exemple.fr/x", "abc123"],
] as const) {
  check(`clé masquée : ${raw}`, redactText(raw).includes(expected), false);
}
for (const text of [
  "Affiche /abc.jpg inaccessible (404)",
  "GET https://a.fr/movie?page=2&language=fr",
  "Unexpected token '<', \"<!doctype \"... is not valid JSON",
  "TMDB_API_KEY manquant dans les secrets du Worker.",
]) {
  check(`texte sans clé inchangé : ${text}`, redactText(text), text);
}
check(
  "très long texte masqué sans délai",
  (() => {
    const started = Date.now();
    redactText("a-".repeat(200_000));
    return Date.now() - started < 2000;
  })(),
  true
);
const plainError = new TypeError("réseau coupé");
check("erreur sans clé : même objet", redactError(plainError) === plainError, true);
const leaky = redactError(new TypeError('refus de {"apiKey":"abc123"}')) as Error;
check(
  "erreur avec une clé : masquée dans le message et la pile, type gardé",
  [leaky.name, `${leaky.message}${leaky.stack}`.includes("abc123")],
  ["TypeError", false]
);
const event = {
  message: "apiKey=abc123",
  exception: { values: [{ value: 'token: "abc123"' }, {}] },
  breadcrumbs: [{ category: "console", data: { arguments: [{ apiKey: "abc123", page: 2 }] } }],
  extra: { message: "x-api-key: abc123" },
  request: { url: "https://seancy.com/api/integrations/radarr", data: { apiKey: "abc123" } },
};
redactEvent(event);
check(
  "événement Sentry : aucune clé, corps de la requête retiré, reste gardé",
  [JSON.stringify(event).includes("abc123"), "data" in event.request, event.request.url],
  [false, false, "https://seancy.com/api/integrations/radarr"]
);

// Serveurs enregistrés sur le compte --------------------------------------

const radarr: ArrConnection = {
  url: "https://radarr.exemple.fr",
  apiKey: "cle",
  qualityProfileId: 4,
  rootFolderPath: "/films",
  searchOnAdd: true,
  monitor: "all",
};
const jellyfin = {
  url: "https://jellyfin.exemple.fr",
  token: "jeton",
  deviceId: "appareil",
  userId: "u1",
  userName: "Léa",
  serverId: "srv",
  serverName: "Salon",
  autoImport: true,
  importedUntil: 1000,
};

check("serveur : champs inconnus retirés", cleanConnection("radarr", { ...radarr, x: 1 }), radarr);
check("Jellyfin : relu tel quel", cleanConnection("jellyfin", jellyfin), jellyfin);
check(
  "Jellyfin : premier import pas encore fait, date illisible ignorée",
  cleanConnection("jellyfin", { ...jellyfin, importedUntil: "hier" })?.importedUntil,
  null
);
const seerr = {
  url: "https://seerr.exemple.fr",
  apiKey: "cle",
  userId: 7,
  userName: "Léa",
  active: true,
};
check("Seerr : relu tel quel", cleanConnection("seerr", { ...seerr, x: 1 }), seerr);
check(
  "Seerr refusé : adresse locale, clé impossible en en-tête, compte pas choisi ou faux",
  [
    cleanConnection("seerr", { ...seerr, url: "http://192.168.1.10:5055" }),
    cleanConnection("seerr", { ...seerr, apiKey: "clé\nx: y" }),
    cleanConnection("seerr", { ...seerr, userId: undefined }),
    cleanConnection("seerr", { ...seerr, userId: "7" }),
    cleanConnection("seerr", { ...seerr, userId: 0 }),
  ],
  [null, null, null, null, null]
);
const unused = { ...seerr, active: false };
for (const [name, integrations, expected] of [
  ["rien de relié : Seerr d'abord", { jellyfin }, "seerr"],
  ["Seerr seul", { seerr }, "seerr"],
  ["Radarr seul", { radarr }, "arr"],
  ["tout relié, Seerr choisi", { seerr, radarr, sonarr: radarr }, "seerr"],
  ["tout relié, Radarr et Sonarr choisis", { seerr: unused, radarr }, "arr"],
  ["Radarr et Sonarr choisis, pas encore reliés : Seerr sert encore", { seerr: unused }, "seerr"],
] as const) {
  check(`demandes : ${name}`, requestTarget(integrations), expected);
}
for (const [name, change] of [
  ["sans clé", { apiKey: "" }],
  ["adresse javascript:", { url: "javascript:alert(1)" }],
  ["adresse avec identifiants", { url: "https://a:b@exemple.fr" }],
  ["profil qui n'est pas un nombre", { qualityProfileId: "4" }],
  ["dossier trop long", { rootFolderPath: "x".repeat(2000) }],
] as const) {
  check(`serveur refusé : ${name}`, cleanConnection("radarr", { ...radarr, ...change }), null);
}
check(
  "stockage abîmé : seul le serveur valable est gardé",
  cleanIntegrations({ radarr, sonarr: "?", jellyfin: { url: "https://exemple.fr" }, autre: {} }),
  { radarr }
);

const moved = { ...radarr, url: "https://nouveau.exemple.fr" };
const account = (connections: object, unreadable: "radarr"[] = []) => ({ connections, unreadable });
check(
  "nouvel appareil : reprend les serveurs du compte",
  mergeAccount({}, [], account({ jellyfin, radarr })),
  { integrations: { jellyfin, radarr }, pending: [] }
);
check(
  "serveur modifié ou retiré ailleurs : le compte fait foi",
  mergeAccount({ jellyfin, radarr }, [], account({ radarr: moved })),
  { integrations: { radarr: moved }, pending: [] }
);
check(
  "ajout pas encore envoyé : gardé",
  mergeAccount({ radarr: moved }, ["radarr"], account({ jellyfin, radarr })),
  { integrations: { jellyfin, radarr: moved }, pending: ["radarr"] }
);
check(
  "retrait pas encore envoyé : ne revient pas",
  mergeAccount({}, ["radarr"], account({ radarr })),
  { integrations: {}, pending: ["radarr"] }
);
check(
  "clé de chiffrement changée : l'appareil renvoie sa copie",
  mergeAccount({ radarr }, [], account({}, ["radarr"])),
  { integrations: { radarr }, pending: ["radarr"] }
);
check(
  "clé de chiffrement changée, rien sur l'appareil",
  mergeAccount({}, [], account({}, ["radarr"])),
  { integrations: {}, pending: [] }
);
check(
  "même contenu : même objet, la fiche ouverte ne recharge pas",
  mergeAccount({ radarr }, [], account({ radarr: { ...radarr } })).integrations.radarr === radarr,
  true
);

const secret = "k".repeat(32);
const sealed = await seal(secret, "clé d'API", "integration:1:radarr");
check("chiffrement : relu", await unseal(secret, sealed, "integration:1:radarr"), "clé d'API");
check(
  "chiffrement : jamais deux fois le même résultat",
  sealed === (await seal(secret, "clé d'API", "integration:1:radarr")),
  false
);
check(
  "chiffrement : illisible depuis un autre compte",
  await unseal(secret, sealed, "integration:2:radarr"),
  null
);
check(
  "chiffrement : illisible avec un autre secret",
  await unseal("z".repeat(32), sealed, "integration:1:radarr"),
  null
);
check("chiffrement : valeur abîmée", await unseal(secret, "v1.???", "integration:1:radarr"), null);
check(
  "secret : absent, trop court, collé avec un retour à la ligne",
  [usableSecret(undefined), usableSecret("court"), usableSecret(`${secret}\n`)],
  [null, null, secret]
);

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
check(
  "import automatique : repart du dernier titre vu, ni commencé ni daté de 2099",
  latestPlayedAt(
    [
      movie("a", 1, true, 10),
      movie("b", 2, false, 50),
      movie("c", 3, true, Date.UTC(2099, 0, 1)),
      movie("d", 4, true, null),
    ],
    [watchedEpisode(1, 30)],
    1000
  ),
  30
);
check("import automatique : rien de daté", latestPlayedAt([], []), 0);

// Faux serveurs -----------------------------------------------------------

interface Call {
  method: string;
  url: URL;
  headers: IncomingMessage["headers"];
  raw: string;
  body: Record<string, unknown>;
}

function parseBody(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Pas de corps, ou enveloppe Sentry (un JSON par ligne).
    return {};
  }
}

/** `undefined` : 404. Un nombre : ce statut, sans corps. Un objet avec
 * `__status` (et `__location`) : ce statut, avec un corps. */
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
        raw,
        body: parseBody(raw),
      };
      calls.push(call);
      const answer = handler(call);
      if (answer === undefined || typeof answer === "number") {
        res.writeHead(typeof answer === "number" ? answer : 404).end();
        return;
      }
      const { __status: status = 200, __location: location } = (
        typeof answer === "object" ? answer : {}
      ) as { __status?: number; __location?: string };
      res.writeHead(status, location ? { location } : {});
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

// Une vraie erreur du Worker, du SDK Sentry jusqu'au réseau : la requête reçue
// porte une clé, le Worker vient d'appeler un serveur privé, l'erreur répète la clé.
interface FetchHandler {
  fetch(request: Request, env: object, ctx: object): Promise<Response>;
}
// Chemin dynamique : un import normal amènerait ici les types Cloudflare de tout le Worker.
const { withSentry } = (await import(new URL("../worker/sentry.ts", import.meta.url).href)) as {
  withSentry: (handler: FetchHandler) => FetchHandler;
};
await withServer(
  () => ({}),
  async (url, calls) => {
    const env = { SENTRY_DSN: `${url.replace("http://", "http://public@")}/1` };
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
      passThroughOnException: () => undefined,
    };
    const worker = withSentry({
      async fetch(request) {
        const body = await request.text();
        await fetch(`${url}/adresse-privee`);
        throw new Error(`enregistrement impossible : ${body}`);
      },
    });
    const request = new Request("https://seancy.com/api/integrations/radarr", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: "seancy_session=abc123" },
      body: JSON.stringify({ apiKey: "abc123" }),
    });
    const outcome = await failure(worker.fetch(request, env, ctx));
    await Promise.all(pending);
    const sent = calls
      .filter((call) => call.url.pathname.includes("/envelope"))
      .map((call) => call.raw)
      .join("\n");
    check(
      "Sentry : l'erreur arrive, sans la clé, le corps, le cookie ni l'adresse appelée",
      {
        outcome,
        received: sent.includes("enregistrement impossible"),
        key: sent.includes("abc123"),
        address: sent.includes("adresse-privee"),
      },
      { outcome: "failed", received: true, key: false, address: false }
    );
  }
);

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

// Bibliothèque lue du plus récent au plus ancien : 150 films vus, un par
// seconde, puis un épisode vu juste après le premier film.
const played = [
  { Id: "e1", Type: "Episode", SeriesId: "s1", ParentIndexNumber: 1, IndexNumber: 3, at: 150_500 },
  ...Array.from({ length: 150 }, (_, i) => ({
    Id: `m${150 - i}`,
    Type: "Movie",
    ProviderIds: { Tmdb: String(150 - i) },
    at: (150 - i) * 1000,
  })),
].map(({ at, ...item }) => ({
  ...item,
  UserData: { Played: true, LastPlayedDate: new Date(at).toISOString() },
}));

await withServer(
  ({ url }) => {
    if (url.searchParams.get("ids")) {
      return {
        Items: [{ Id: url.searchParams.get("ids"), Type: "Series", ProviderIds: { Tmdb: "50" } }],
      };
    }
    const start = Number(url.searchParams.get("startIndex"));
    return { Items: played.slice(start, start + Number(url.searchParams.get("limit"))) };
  },
  async (url, calls) => {
    const connection = { ...jellyfin, url };
    const recent = await listPlayedSince(connection, 148_000);
    check(
      "import automatique : seulement ce qui est plus récent, série retrouvée",
      [recent.titles.map((title) => `${title.mediaType}:${title.tmdbId}`), recent.episodes.length],
      [["movie:150", "movie:149", "tv:50"], 1]
    );
    check("import automatique : une page, puis la série", calls.length, 2);
    calls.length = 0;
    const none = await listPlayedSince(connection, 150_500);
    check(
      "import automatique : rien de nouveau, une seule requête",
      [none.titles.length, none.episodes.length, calls.length],
      [0, 0, 1]
    );
    check(
      "import automatique : plusieurs pages si besoin",
      (await listPlayedSince(connection, 0)).titles.length,
      151
    );
  }
);

// 1 : administrateur, à qui appartient la clé. 7 : compte choisi. 8 : compte sans
// droit de demander. Le reste remplit deux pages.
const seerrUsers = Array.from({ length: 130 }, (_, i) => ({
  id: i + 1,
  displayName: i === 129 ? "  " : `Compte ${i + 1}`,
  email: `compte${i + 1}@exemple.fr`,
}));
const seerrRequests: Record<string, unknown>[] = [];
await withServer(
  ({ url, method, headers, body }) => {
    // Comme Seerr : au nom de l'administrateur, sauf si un autre compte est demandé.
    const userId = Number(headers["x-api-user"] ?? 1);
    if (headers["x-api-key"] !== "cle" || !seerrUsers.some(({ id }) => id === userId)) {
      return { status: 403, error: "accès refusé", __status: 403 };
    }
    switch (`${method} ${url.pathname}`) {
      case "GET /api/v1/auth/me":
        return { id: userId, displayName: `Compte ${userId}` };
      case "GET /api/v1/user": {
        const skip = Number(url.searchParams.get("skip"));
        const take = Number(url.searchParams.get("take"));
        return {
          pageInfo: { results: seerrUsers.length },
          results: seerrUsers.slice(skip, skip + take),
        };
      }
      case "GET /api/v1/movie/1":
        return { id: 1, mediaInfo: { status: 5 } };
      case "GET /api/v1/movie/2":
        return { id: 2, ...(seerrRequests.length > 0 ? { mediaInfo: { status: 3 } } : {}) };
      case "GET /api/v1/movie/3":
        return { id: 3, mediaInfo: { status: 6 } };
      case "GET /api/v1/tv/50":
        return { id: 50, mediaInfo: { status: 4 } };
      case "POST /api/v1/request":
        if (body.mediaId === 3 || userId === 8) {
          return { message: "bloqué, ou pas le droit", __status: 403 };
        }
        seerrRequests.push({ ...body, requestedBy: userId });
        return { id: 1, status: 2 };
      case "GET /api/v1/movie/4":
        return "x".repeat(4_000_000);
      default:
        return { message: "introuvable", __status: 404 };
    }
  },
  async (url, calls) => {
    const server = { ...seerr, url };
    const users = await listSeerrUsers({ url, apiKey: "cle" });
    check(
      "Seerr : comptes lus avec la clé seule, toutes les pages, nom et numéro seulement",
      [users.length, users[6], users.at(-1), calls.length, calls[0].headers["x-api-user"]],
      [130, { id: 7, name: "Compte 7" }, { id: 130, name: "#130" }, 2, undefined]
    );
    check("Seerr : compte accepté", await failure(checkSeerr(server)), "aucune erreur");
    check(
      "Seerr : clé refusée, compte supprimé",
      [
        await failure(listSeerrUsers({ url, apiKey: "non" })),
        await failure(getSeerrStatus({ ...server, apiKey: "non" }, "movie", 1)),
        await failure(checkSeerr({ ...server, userId: 999 })),
      ],
      ["unauthorized", "unauthorized", "unauthorized"]
    );
    check(
      "Seerr : état d'un titre",
      [
        await getSeerrStatus(server, "movie", 1),
        await getSeerrStatus(server, "movie", 2),
        await getSeerrStatus(server, "tv", 50),
      ],
      ["available", "none", "partial"]
    );
    check("Seerr : demande d'un film", await requestOnSeerr(server, "movie", 2), "processing");
    await requestOnSeerr(server, "tv", 50);
    check("Seerr : demandes faites au nom du compte choisi", seerrRequests, [
      { mediaType: "movie", mediaId: 2, requestedBy: 7 },
      { mediaType: "tv", mediaId: 50, seasons: "all", requestedBy: 7 },
    ]);
    check(
      "Seerr : titre bloqué, compte sans droit de demander",
      [
        await failure(requestOnSeerr(server, "movie", 3)),
        await failure(requestOnSeerr({ ...server, userId: 8 }, "movie", 2)),
      ],
      ["refused", "refused"]
    );
    check(
      "Seerr : réponse démesurée abandonnée",
      await failure(getSeerrStatus(server, "movie", 4)),
      "unsupported"
    );
    check("Seerr : titre inconnu", await failure(getSeerrStatus(server, "movie", 999)), "failed");
  }
);
await withServer(
  ({ url }) =>
    url.pathname === "/api/v1/user"
      ? { results: seerrUsers.slice(0, 100) }
      : { id: 1, displayName: "admin" },
  async (url, calls) => {
    check(
      "Seerr : version qui ignore le compte choisi refusée, plutôt que demander au nom de l'administrateur",
      await failure(checkSeerr({ ...seerr, url })),
      "unsupported"
    );
    calls.length = 0;
    check(
      "Seerr : nombre de comptes inconnu, une seule page lue",
      [(await listSeerrUsers({ url, apiKey: "cle" })).length, calls.length],
      [100, 1]
    );
  }
);
await withServer(
  () => ({ __status: 302, __location: "https://ailleurs.exemple.fr/" }),
  async (url, calls) => {
    check(
      "Seerr : redirection jamais suivie",
      [await failure(listSeerrUsers({ url, apiKey: "cle" })), calls.length],
      ["unsupported", 1]
    );
  }
);
check(
  "Seerr : serveur éteint, adresse de Seancy refusée",
  [
    await failure(listSeerrUsers({ url: "http://127.0.0.1:1", apiKey: "cle" })),
    await failure(listSeerrUsers({ url: "https://admin.seancy.com", apiKey: "cle" })),
  ],
  ["offline", "unsupported"]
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
