// Masque les clés, jetons et mots de passe avant qu'un texte ou un événement
// parte dans un journal (console, journaux Cloudflare, Sentry). Partagé par
// src/core/logger.ts et worker/logger.ts, worker/sentry.ts. Logique pure,
// testée par scripts/verify-integrations.ts.
//
// Dernier filet : le code n'est pas censé journaliser une clé, mais une erreur
// peut en citer une (corps renvoyé par un serveur, adresse avec `api_key=`…).

const MASK = "[masqué]";

const SECRET_NAME = "api[-_]?key|token|password|passwd|secret|authorization|cookie";
const SECRET_FIELD = new RegExp(SECRET_NAME, "i");
// `"apiKey":"…"`, `X-Api-Key: …`, `Token="…"`, `?api_key=…`. Préfixe borné : un
// très long mot ne doit pas coûter un temps de calcul démesuré.
const SECRET_PAIR = new RegExp(
  `((?:[\\w-]{0,40})(?:${SECRET_NAME})\\\\?["']?\\s*[:=]\\s*)` +
    `(\\\\?"(?:[^"\\\\]|\\\\[^"])*\\\\?"|'[^']*'|[^\\s"',;&}\\]]+)`,
  "gi"
);
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w.~+/=-]+/gi;
const URL_CREDENTIALS = /\/\/[^\s/@:]+:[^\s/@]+@/g;

export function redactText(text: string): string {
  return text
    .replace(URL_CREDENTIALS, `//${MASK}@`)
    .replace(AUTH_SCHEME, `$1 ${MASK}`)
    .replace(SECRET_PAIR, `$1${MASK}`);
}

const MAX_DEPTH = 8;

/** Copie de `value`, clés masquées d'après le nom du champ et le contenu des textes. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return redactText(value);
  }
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, depth + 1));
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      typeof entry === "string" && SECRET_FIELD.test(name) ? MASK : redactValue(entry, depth + 1),
    ])
  );
}

/** Même erreur s'il n'y a rien à masquer (Sentry regroupe par type et par pile). */
export function redactError(err: unknown): unknown {
  if (!(err instanceof Error)) {
    return redactValue(err);
  }
  const message = redactText(err.message);
  const stack = err.stack === undefined ? undefined : redactText(err.stack);
  if (message === err.message && stack === err.stack) {
    return err;
  }
  const clean = new Error(message);
  clean.name = err.name;
  clean.stack = stack;
  return clean;
}

/** Ce que ce module lit d'un événement Sentry (navigateur ou Worker). */
interface LoggedEvent {
  message?: string;
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: unknown[];
  extra?: Record<string, unknown>;
  request?: { data?: unknown };
}

/** À appeler dans `beforeSend` : modifie l'événement sur place. */
export function redactEvent(event: LoggedEvent): void {
  if (event.message) {
    event.message = redactText(event.message);
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) {
      exception.value = redactText(exception.value);
    }
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = redactValue(event.breadcrumbs) as unknown[];
  }
  if (event.extra) {
    event.extra = redactValue(event.extra) as Record<string, unknown>;
  }
  // Corps de la requête : jamais envoyé, quel que soit le réglage du SDK.
  delete event.request?.data;
}
