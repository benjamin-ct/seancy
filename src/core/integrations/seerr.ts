// Seerr, vu du navigateur : passe par le Worker de Seancy, qui lit le serveur
// enregistré sur le compte et l'appelle lui-même (voir worker/seerr.ts).
import type { MediaType } from "../types/tmdb.ts";
import {
  SEERR_ERROR_KINDS,
  type SeerrConnection,
  type SeerrErrorKind,
  type SeerrServer,
  type SeerrStatus,
  type SeerrUser,
} from "./connections.ts";
import { IntegrationError } from "./request.ts";

interface WorkerAnswer {
  kind?: unknown;
  status?: SeerrStatus;
  users?: SeerrUser[];
}

async function callWorker(path: string, body?: unknown): Promise<WorkerAnswer> {
  let res: Response;
  try {
    res = await fetch(
      `/api/integrations/seerr${path}`,
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
    );
  } catch {
    throw new IntegrationError("failed");
  }
  const data = (await res.json().catch(() => ({}))) as WorkerAnswer;
  if (!res.ok) {
    const kind = SEERR_ERROR_KINDS.find((known): known is SeerrErrorKind => known === data.kind);
    throw new IntegrationError(kind ?? "failed", res.status);
  }
  return data;
}

/** Test de connexion : comptes du serveur, par ordre alphabétique. Échoue avec
 * une IntegrationError si l'adresse ou la clé ne convient pas. */
export async function listSeerrUsers({ url, apiKey }: SeerrServer): Promise<SeerrUser[]> {
  const { users = [] } = await callWorker("/users", { url, apiKey });
  return users.sort((a, b) => a.name.localeCompare(b.name));
}

/** Échoue avec une IntegrationError si Seerr n'accepte pas le compte choisi. */
export async function checkSeerr(connection: SeerrConnection): Promise<void> {
  await callWorker("/check", connection);
}

export async function getSeerrStatus(mediaType: MediaType, tmdbId: number): Promise<SeerrStatus> {
  const query = new URLSearchParams({ mediaType, tmdbId: String(tmdbId) });
  return (await callWorker(`/title?${query}`)).status ?? "none";
}

export async function requestOnSeerr(mediaType: MediaType, tmdbId: number): Promise<SeerrStatus> {
  return (await callWorker("/request", { mediaType, tmdbId })).status ?? "pending";
}
