// Appel d'un serveur personnel depuis le navigateur, sans passer par le Worker
// de Seancy : il garde l'adresse et la clé (accountSync.ts), mais n'appelle pas
// ces serveurs, sauf Seerr (seerr.ts). Ces erreurs ne sont pas envoyées au
// journal (logger.ts → Sentry), qui n'a pas à savoir où se trouve le serveur de
// l'utilisateur.
import type { SeerrErrorKind } from "./connections.ts";

export type IntegrationErrorKind =
  | SeerrErrorKind
  /** Serveur injoignable, contenu mixte ou CORS : le navigateur ne dit pas lequel. */
  | "unreachable"
  /** Clé ou mot de passe refusé. */
  | "unauthorized"
  /** Le serveur répond, mais ce n'est pas le logiciel attendu ou pas la bonne version. */
  | "unsupported"
  | "failed";

export class IntegrationError extends Error {
  readonly kind: IntegrationErrorKind;
  readonly status: number | null;

  constructor(kind: IntegrationErrorKind, status: number | null = null) {
    super(`integration: ${kind}`);
    this.name = "IntegrationError";
    this.kind = kind;
    this.status = status;
  }
}

export function errorKind(err: unknown): IntegrationErrorKind {
  return err instanceof IntegrationError ? err.kind : "failed";
}

interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** Réponse JSON du serveur (`null` si elle est vide). */
export async function requestJson(
  url: string,
  { method = "GET", headers = {}, body, timeoutMs = DEFAULT_TIMEOUT_MS }: RequestOptions = {}
): Promise<unknown> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch {
    throw new IntegrationError("unreachable");
  }
  if (res.status === 401 || res.status === 403) {
    throw new IntegrationError("unauthorized", res.status);
  }
  if (!res.ok) {
    throw new IntegrationError("failed", res.status);
  }
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Page HTML d'un proxy ou d'un autre logiciel.
    throw new IntegrationError("unsupported", res.status);
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
