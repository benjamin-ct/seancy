// Wrapper de log unique pour le client React : uniformise les
// `console.error`/`console.warn` dispersés précédemment et les fait remonter
// dans Sentry. `ensureSentryInit` récupère le DSN depuis le worker (voir
// /api/sentry-dsn, worker/index.ts) plutôt que de le coder en dur au build —
// même logique que la clé "site" reCAPTCHA (RegionContext). Tant qu'aucun
// DSN n'est renvoyé (dev local, ou avant que le secret Cloudflare ne soit
// posé), Sentry reste non initialisé et capture*() est un no-op silencieux.
//
// Le SDK est chargé à la demande (`import()`), une fois le DSN connu : il
// n'alourdit plus le bundle initial, et n'est jamais téléchargé sans DSN
// (audit H6).
import { redactError, redactEvent, redactText } from "./lib/redact.ts";

type SentryModule = typeof import("./sentryClient.ts");

let sentryInitPromise: Promise<void> | null = null;
let sentry: SentryModule | null = null;

// Mêmes hostnames que worker/sentry.ts (dupliqués plutôt qu'importés : ce
// fichier est bundlé côté client, worker/sentry.ts dépend de
// @sentry/cloudflare). Sans environment explicite, le SDK retombe sur
// "production" par défaut — voir ticket Trello "Dashboard de suivis de
// Claude".
const PRODUCTION_HOSTNAME = "seancy.com";
// Espace admin (voir worker/admin.ts) : même Worker, domaine à part, compté
// comme la prod (voir worker/sentry.ts, ADMIN_HOSTNAME) — sans cette entrée,
// les erreurs client de admin.seancy.com retombaient à tort sur "preview"
// (Sentry SEANCY-LOGS-3T).
const ADMIN_HOSTNAME = "admin.seancy.com";
const PREPROD_HOSTNAME = "seancy-develop.creusatbenjamin.workers.dev";

function getEnvironmentName(hostname: string): "production" | "preprod" | "preview" {
  if (hostname === PRODUCTION_HOSTNAME || hostname === ADMIN_HOSTNAME) {
    return "production";
  }
  if (hostname === PREPROD_HOSTNAME) {
    return "preprod";
  }
  return "preview";
}

function isOwnUrl(url: unknown): boolean {
  try {
    return new URL(String(url), window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function ensureSentryInit(): Promise<void> {
  if (!sentryInitPromise) {
    sentryInitPromise = fetch("/api/sentry-dsn")
      .then((res) => res.json())
      .then(async ({ dsn }: { dsn?: string | null }) => {
        if (dsn) {
          const module = await import("./sentryClient.ts");
          // Tag partagé avec le Worker (worker/sentry.ts) et le script de
          // logs infra du NAS : permet de filtrer un seul projet Sentry
          // plutôt que d'en séparer un par source (voir ticket Trello
          // "Avenir du développement").
          module.init({
            dsn,
            tracesSampleRate: 0,
            environment: getEnvironmentName(window.location.hostname),
            initialScope: { tags: { source: "app" } },
            // Sentry note les dernières requêtes faites avant une erreur. On
            // ne garde que celles vers Seancy : l'adresse d'un serveur
            // personnel (core/integrations/) ne doit pas quitter l'appareil.
            beforeBreadcrumb: (breadcrumb) =>
              (breadcrumb.category === "fetch" || breadcrumb.category === "xhr") &&
              !isOwnUrl(breadcrumb.data?.url)
                ? null
                : breadcrumb,
            // Erreurs non interceptées comprises : aucune clé ni jeton ne part.
            beforeSend(event) {
              redactEvent(event);
              return event;
            },
          });
          sentry = module;
        }
      })
      .catch(() => {
        // Pas de réseau / API indisponible : on continue sans Sentry, les
        // console.error/warn restent le seul filet dans ce cas.
      });
  }
  return sentryInitPromise;
}

// Une erreur levée avant la fin de l'initialisation est envoyée dès que le
// SDK est prêt, plutôt que perdue. Sans `ensureSentryInit` préalable (client
// automatisé, voir main.tsx), rien n'est envoyé.
function withSentry(send: (module: SentryModule) => void): void {
  if (sentry) {
    send(sentry);
    return;
  }
  void sentryInitPromise?.then(() => {
    if (sentry) {
      send(sentry);
    }
  });
}

export function logError(rawMessage: string, rawErr: unknown): void {
  const message = redactText(rawMessage);
  const err = redactError(rawErr);
  console.error(message, err);
  const error = err instanceof Error ? err : new Error(`${message}: ${String(err)}`);
  withSentry((module) => module.captureException(error));
}

export function logWarn(rawMessage: string, rawErr?: unknown): void {
  const message = redactText(rawMessage);
  const err = redactError(rawErr);
  console.warn(message, err);
  const text = err ? `${message} ${String(err)}` : message;
  // Sentry.logger (feature Logs), pas captureMessage (feature Issues) : un
  // warning n'est pas une erreur à trier, il doit apparaître dans l'onglet
  // Logs plutôt que polluer le flux d'Issues (voir ticket Trello "Dashboard
  // de suivis de Claude").
  withSentry((module) => module.logger.warn(text));
}
