// Seerr, vu du navigateur : passe par le Worker de Seancy, qui lit le serveur
// enregistré sur le compte et l'appelle lui-même (voir worker/seerr.ts).
import type { MediaType } from "../types/tmdb.ts";
import {
  SEERR_ERROR_KINDS,
  type SeerrConnection,
  type SeerrErrorKind,
  type SeerrStatus,
} from "./connections.ts";
import { IntegrationError } from "./request.ts";

async function callWorker(path: string, body?: unknown): Promise<{ status?: SeerrStatus }> {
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
  const data = (await res.json().catch(() => ({}))) as { kind?: unknown; status?: SeerrStatus };
  if (!res.ok) {
    const kind = SEERR_ERROR_KINDS.find((known): known is SeerrErrorKind => known === data.kind);
    throw new IntegrationError(kind ?? "failed", res.status);
  }
  return data;
}

/** Échoue avec une IntegrationError si l'adresse ou la clé ne convient pas. */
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
