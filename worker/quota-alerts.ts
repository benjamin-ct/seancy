// Alertes de quota (notification aux administrateurs et rappel dans les cartes
// du tableau de bord) : volumes inclus du forfait Cloudflare qui approchent de
// leur fin (80 %, ou épuisés avant la remise à zéro au rythme actuel) ou sont
// épuisés, neurones Workers AI gratuits du jour, et fenêtres du quota de
// l'abonnement Claude (80 % ou alerte de Claude, puis atteint), et pic de
// requêtes du jour (robot qui aspire le site). Chaque alerte a
// une clé propre à sa période : envoyée une seule fois (meta « quotaAlerts »,
// worker/tickets.ts). Logique pure : vérifiée par scripts/verify-quota-alerts.ts.
import { PAID, type Usage } from "./cloudflare-usage.ts";
import type { Limit } from "./claude-usage.ts";

export interface QuotaAlert {
  key: string;
  level: "warn" | "bad";
  text: string;
}

const DAY = 86_400_000;
const pct = (n: number) => `${Math.round(n * 100)} %`;
const dateFr = (t: number) =>
  new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
const whenFr = (t: number) =>
  new Date(t).toLocaleString("fr-FR", {
    weekday: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
const CLAUDE_NAMES: Record<string, string> = {
  five_hour: "session de 5 h",
  seven_day: "semaine",
  seven_day_opus: "semaine Opus",
  seven_day_sonnet: "semaine Sonnet",
};

/** Volumes Cloudflare du forfait (période de facturation en cours, neurones du jour). */
export function cloudflareAlerts(u: Usage, now = Date.now()): QuotaAlert[] {
  const m = u.month;
  const end = Date.parse(`${m.renews}T00:00:00Z`);
  const out: QuotaAlert[] = [];
  for (const [name, used, included, rate] of [
    ["Requêtes des Workers", m.requests, PAID.requests.included, m.perDay?.requests ?? 0],
    ["Temps de calcul", m.cpuMs, PAID.cpuMs.included, m.perDay?.cpuMs ?? 0],
    ["D1 · lignes lues", m.rowsRead, PAID.rowsRead.included, m.perDay?.rowsRead ?? 0],
    ["D1 · lignes écrites", m.rowsWritten, PAID.rowsWritten.included, m.perDay?.rowsWritten ?? 0],
    // Stockage : ne se consomme pas au fil du mois, pas de projection
    ["D1 · stockage", u.storage, PAID.storage.included, 0],
  ] as const) {
    const share = used / included;
    const key = `cf:${name}:${m.from}`;
    if (share >= 1) {
      out.push({
        key: `${key}:bad`,
        level: "bad",
        text: `Cloudflare : ${name} au-delà de l'inclus (${pct(share)}), facturé jusqu'au ${dateFr(end)}`,
      });
      continue;
    }
    // Au rythme des 3 derniers jours complets (la moyenne de la période garderait un pic passé, comme le robot
    // bloqué le 18 nov.) : épuisé avant la remise à zéro ?
    const outAt = rate > 0 ? now + ((included - used) / rate) * DAY : 0;
    if (share >= 0.8 || (outAt && outAt < end)) {
      out.push({
        key: `${key}:warn`,
        level: "warn",
        text:
          share >= 0.8
            ? `Cloudflare : ${name} à ${pct(share)} de l'inclus, remise à zéro le ${dateFr(end)}`
            : `Cloudflare : ${name} à ${pct(share)} de l'inclus, épuisé vers le ${dateFr(outAt)} au rythme des derniers jours (remise à zéro le ${dateFr(end)})`,
      });
    }
  }
  const spike = requestSpike(u);
  if (spike) {
    out.push(spike);
  }
  const ai = u.neurons / PAID.neuronsPerDay.included;
  if (ai >= 0.8) {
    out.push({
      key: `cf:neurons:${u.day}:${ai >= 1 ? "bad" : "warn"}`,
      level: ai >= 1 ? "bad" : "warn",
      text:
        ai >= 1
          ? `Cloudflare : neurones Workers AI gratuits du jour épuisés (${pct(ai)}), facturés jusqu'à minuit UTC`
          : `Cloudflare : neurones Workers AI gratuits du jour à ${pct(ai)}`,
    });
  }
  return out;
}

/** Seuils du pic de requêtes : au moins SPIKE_MIN dans la journée, et SPIKE_FACTOR fois un jour habituel. */
export const SPIKE_MIN = 150_000;
export const SPIKE_FACTOR = 3;

/**
 * Pic de requêtes des Workers dans la journée en cours (UTC, même incomplète) :
 * plus de SPIKE_MIN et plus de SPIKE_FACTOR fois la médiane des jours
 * précédents. La médiane ignore un pic récent qui fausserait une moyenne. En
 * déc. 2026, ExaSearchBot est passé de ~70 000 à 235 000 requêtes par jour,
 * puis 900 000, sans que l'alerte sur le rythme du mois ne parte assez tôt.
 */
export function requestSpike(u: Usage): QuotaAlert | null {
  const history = u.history ?? [];
  const today = history.find((d) => d.date === u.day)?.requests ?? 0;
  const before = history
    .filter((d) => d.date < u.day)
    .map((d) => d.requests)
    .sort((a, b) => a - b);
  const mid = before.length >> 1;
  const usual = !before.length
    ? 0
    : before.length % 2
      ? before[mid]
      : Math.round((before[mid - 1] + before[mid]) / 2);
  if (today < SPIKE_MIN || today < usual * SPIKE_FACTOR) {
    return null;
  }
  const k = (n: number) => `${Math.round(n / 1000)} k`;
  return {
    key: `cf:spike:${u.day}`,
    level: "warn",
    text: `Cloudflare : pic de requêtes des Workers aujourd'hui (${k(today)}${before.length ? `, ~${k(usual)} un jour habituel` : ""}), sans doute un robot. Voir Cloudflare › seancy.com › Sécurité › Analytics, trafic par user-agent`,
  };
}

/** Fenêtres du quota de l'abonnement Claude (dernier relevé de chacune, encore valable). */
export function claudeAlerts(limits: Limit[], now = Date.now()): QuotaAlert[] {
  const out: QuotaAlert[] = [];
  for (const l of limits) {
    if (l.resetsAt && l.resetsAt <= now) {
      continue;
    }
    const name = CLAUDE_NAMES[l.type] ?? l.type;
    const reset = l.resetsAt ? `, remis à zéro ${whenFr(l.resetsAt)}` : "";
    const key = `claude:${l.type}:${l.resetsAt || new Date(l.at).toISOString().slice(0, 10)}`;
    if (l.status === "rejected" || (l.used ?? 0) >= 100) {
      out.push({
        key: `${key}:bad`,
        level: "bad",
        text: `Claude : quota de la ${name} atteint, les tickets attendent${reset}`,
      });
    } else if (l.status === "allowed_warning" || (l.used ?? 0) >= 80) {
      out.push({
        key: `${key}:warn`,
        level: "warn",
        text: `Claude : quota de la ${name} à ${l.used == null ? "plus de 80 %" : `${Math.round(l.used)} %`}${reset}`,
      });
    }
  }
  return out;
}

/** Alertes pas encore envoyées, et la liste des clés envoyées à garder (les 60 dernières). */
export function newAlerts(
  alerts: QuotaAlert[],
  sent: string[]
): { fresh: QuotaAlert[]; sent: string[] } {
  const fresh = alerts.filter((a) => !sent.includes(a.key));
  return { fresh, sent: [...fresh.map((a) => a.key), ...sent].slice(0, 60) };
}
