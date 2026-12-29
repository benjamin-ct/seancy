// Appels à Seerr (ex-Overseerr et Jellyseerr), qui répartit lui-même les
// demandes entre Radarr et Sonarr. Seul serveur relié appelé par le Worker :
// l'API de Seerr n'envoie pas d'en-têtes CORS, un navigateur ne peut donc pas
// l'appeler depuis Seancy (contrairement à Jellyfin, Radarr et Sonarr).
//
// Le Worker appelle ici une adresse choisie par l'utilisateur. Limites :
//  - https et nom de domaine public seulement (parsePublicServerUrl), jamais
//    une adresse de Seancy ;
//  - chemins fixes, aucune redirection suivie, délai et taille bornés ;
//  - seuls un état (« demandé », « disponible »…) et, au moment de relier le
//    serveur, le nom de ses comptes reviennent au navigateur, jamais la réponse
//    du serveur.
//
// La clé d'API de Seerr est celle de son administrateur. L'en-tête `x-api-user`
// fait agir Seerr au nom d'un de ses comptes : la demande porte son nom, et suit
// ses droits, ses quotas et sa règle d'approbation.
// Testé par scripts/verify-integrations.ts.
import type {
  SeerrConnection,
  SeerrErrorKind,
  SeerrServer,
  SeerrStatus,
  SeerrUser,
} from "../src/core/integrations/connections.ts";
import type { MediaType } from "../src/core/types/tmdb.ts";
import { PRODUCTION_HOSTNAME } from "./hostnames.ts";

const TIMEOUT_MS = 10_000;
// La fiche d'une longue série (saisons, distribution) pèse quelques centaines de Ko.
const MAX_RESPONSE_BYTES = 3_000_000;
const OWN_HOSTS = [PRODUCTION_HOSTNAME, "creusatbenjamin.workers.dev"];

/** Sans adresse ni clé dans le message : une erreur finit dans les journaux. */
export class SeerrError extends Error {
  readonly kind: SeerrErrorKind;

  constructor(kind: SeerrErrorKind) {
    super(`seerr: ${kind}`);
    this.name = "SeerrError";
    this.kind = kind;
  }
}

function isOwnHost(url: string): boolean {
  const { hostname } = new URL(url);
  return OWN_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

async function readText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    return "";
  }
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new SeerrError("unsupported");
    }
    text += decoder.decode(value, { stream: true });
  }
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** Au nom de `userId` s'il est connu, sinon de l'administrateur. */
async function call(
  server: SeerrServer & { userId?: number },
  path: string,
  body?: unknown
): Promise<Answer> {
  if (isOwnHost(server.url)) {
    throw new SeerrError("unsupported");
  }
  let status: number;
  let text: string;
  try {
    const res = await fetch(`${server.url}/api/v1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        accept: "application/json",
        "x-api-key": server.apiKey,
        ...(server.userId === undefined ? {} : { "x-api-user": String(server.userId) }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Une redirection emmènerait la clé vers une adresse pas contrôlée.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    text = await readText(res);
  } catch (err) {
    throw err instanceof SeerrError ? err : new SeerrError("offline");
  }
  if (status === 401) {
    throw new SeerrError("unauthorized");
  }
  // 502 à 504 : serveur éteint derrière son proxy. 52x et 530 : Cloudflare ne
  // trouve pas le nom ou n'arrive pas à joindre le serveur.
  if ((status >= 502 && status <= 504) || status >= 520) {
    throw new SeerrError("offline");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Page HTML d'un portail de connexion ou d'un autre logiciel, redirection.
    throw new SeerrError("unsupported");
  }
  return {
    status,
    body:
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {},
  };
}

const USERS_PER_PAGE = 100;
const MAX_USER_PAGES = 10;
const MAX_NAME_LENGTH = 100;

function toUser(raw: unknown): SeerrUser | null {
  const { id, displayName } = (raw ?? {}) as { id?: unknown; displayName?: unknown };
  if (!Number.isSafeInteger(id)) {
    return null;
  }
  const name = typeof displayName === "string" ? displayName.trim() : "";
  return { id: id as number, name: name.slice(0, MAX_NAME_LENGTH) || `#${id}` };
}

/** Comptes du serveur. Échoue si l'adresse n'est pas celle d'un Seerr ou si la
 * clé est refusée : sert aussi de test de connexion. */
export async function listSeerrUsers(server: SeerrServer): Promise<SeerrUser[]> {
  const users = new Map<number, SeerrUser>();
  let read = 0;
  for (let page = 0; page < MAX_USER_PAGES; page++) {
    const { status, body } = await call(server, `/user?take=${USERS_PER_PAGE}&skip=${read}`);
    if (status === 403) {
      throw new SeerrError("unauthorized");
    }
    const { results, pageInfo } = body;
    if (status !== 200 || !Array.isArray(results)) {
      throw new SeerrError("unsupported");
    }
    for (const user of results.map(toUser)) {
      if (user) {
        users.set(user.id, user);
      }
    }
    read += results.length;
    const total = Number((pageInfo as { results?: unknown } | undefined)?.results);
    if (results.length === 0 || !(read < total)) {
      break;
    }
  }
  if (users.size === 0) {
    throw new SeerrError("unsupported");
  }
  return [...users.values()];
}

/** Seerr accepte bien d'agir au nom du compte choisi. Une version qui ignorerait
 * `x-api-user` répondrait avec l'administrateur : les demandes porteraient son nom. */
export async function checkSeerr(server: SeerrConnection): Promise<void> {
  const { status, body } = await call(server, "/auth/me");
  if (status === 403) {
    throw new SeerrError("unauthorized");
  }
  if (status !== 200 || body.id !== server.userId) {
    throw new SeerrError("unsupported");
  }
}

// `MediaStatus` de Seerr. Tout autre nombre (titre supprimé du serveur, bloqué…)
// compte comme pas demandé : Seerr accepte ou refuse alors la demande lui-même.
const STATUSES: Record<number, SeerrStatus> = {
  2: "pending",
  3: "processing",
  4: "partial",
  5: "available",
};

export async function getSeerrStatus(
  server: SeerrConnection,
  mediaType: MediaType,
  tmdbId: number
): Promise<SeerrStatus> {
  const { status, body } = await call(server, `/${mediaType}/${tmdbId}`);
  if (status === 403) {
    throw new SeerrError("unauthorized");
  }
  if (status !== 200) {
    throw new SeerrError("failed");
  }
  const { mediaInfo } = body;
  const media = mediaInfo && typeof mediaInfo === "object" ? mediaInfo : {};
  return ("status" in media && STATUSES[media.status as number]) || "none";
}

/** Demande le titre (toutes les saisons manquantes d'une série), puis relit son état. */
export async function requestOnSeerr(
  server: SeerrConnection,
  mediaType: MediaType,
  tmdbId: number
): Promise<SeerrStatus> {
  const { status } = await call(server, "/request", {
    mediaType,
    mediaId: tmdbId,
    ...(mediaType === "tv" ? { seasons: "all" } : {}),
  });
  // 409 : déjà demandé, sans doute depuis Seerr. L'état relu le dira.
  if (status !== 403 && status !== 409 && (status < 200 || status >= 300)) {
    throw new SeerrError("failed");
  }
  const current = await getSeerrStatus(server, mediaType, tmdbId);
  // Clé refusée ou compte supprimé : la relecture l'a déjà dit. Reste un titre
  // bloqué, un quota atteint, ou un compte sans droit de demander.
  if (status === 403) {
    throw new SeerrError("refused");
  }
  return current === "none" ? "pending" : current;
}
