// Adresse d'un serveur personnel (Jellyfin, Seerr, Radarr, Sonarr) saisie par
// l'utilisateur : mise en forme et contrôle. Logique pure, testée par
// scripts/verify-integrations.ts.
//
// Sauf pour Seerr (parsePublicServerUrl, appelé par le Worker), le navigateur
// appelle ce serveur directement. Une page HTTPS ne peut pas
// appeler une adresse http:// (contenu mixte), sauf l'appareil lui-même et,
// sur Chrome et Edge, une adresse IP du réseau local ou un nom en .local.

export type ServerUrlResult =
  | {
      ok: true;
      url: string;
      /** http:// sur le réseau local : ne marche pas dans tous les navigateurs. */
      localHttp: boolean;
    }
  | { ok: false; reason: "invalid" | "needs-https" };

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host.startsWith("[")) {
    return host === "[::1]" || /^\[f[cd]/.test(host) || /^\[fe[89ab]/.test(host);
  }
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    // 100.64.0.0/10 : adresses des réseaux privés comme Tailscale.
    (a === 100 && b >= 64 && b <= 127)
  );
}

// Noms réservés aux réseaux privés, introuvables depuis Internet.
const PRIVATE_SUFFIXES = [
  "local",
  "localhost",
  "lan",
  "home",
  "arpa",
  "internal",
  "intranet",
  "corp",
  "test",
  "invalid",
  "example",
  "onion",
];

export type PublicServerUrlResult =
  { ok: true; url: string } | { ok: false; reason: "invalid" | "not-public" };

/** Adresse que le Worker peut appeler lui-même (Seerr) : https et nom de domaine
 * public. Une adresse IP est refusée : Seancy n'a pas à en sonder. */
export function parsePublicServerUrl(raw: string): PublicServerUrlResult {
  // `https://` ajouté d'abord, sinon un nom en .local passerait en http.
  const text = raw.trim();
  const parsed = parseServerUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason === "invalid" ? "invalid" : "not-public" };
  }
  const { protocol, hostname } = new URL(parsed.url);
  const suffix = hostname.split(".").at(-1) ?? "";
  // Dernière partie en lettres : écarte IPv4, IPv6 et un nom terminé par un point.
  const isPublic =
    protocol === "https:" &&
    hostname.includes(".") &&
    /^(?:[a-z]+|xn--[a-z0-9-]+)$/.test(suffix) &&
    !PRIVATE_SUFFIXES.includes(suffix);
  return isPublic ? { ok: true, url: parsed.url } : { ok: false, reason: "not-public" };
}

/** `pageIsHttps` : faux seulement en développement local. */
export function parseServerUrl(raw: string, pageIsHttps = true): ServerUrlResult {
  const text = raw.trim();
  if (!text) {
    return { ok: false, reason: "invalid" };
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
    // Sans protocole, une adresse du réseau local est presque toujours en http.
    if (!hasScheme && isPrivateHost(url.hostname)) {
      url = new URL(`http://${text}`);
    }
  } catch {
    return { ok: false, reason: "invalid" };
  }
  // Identifiants dans l'adresse refusés : fetch() ne les accepte pas.
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password) {
    return { ok: false, reason: "invalid" };
  }
  const http = url.protocol === "http:";
  if (http && pageIsHttps && !isPrivateHost(url.hostname)) {
    return { ok: false, reason: "needs-https" };
  }
  // Adresse recopiée depuis la barre du navigateur (…/web/index.html#/home).
  const path = url.pathname.replace(/\/web(\/.*)?$/, "").replace(/\/+$/, "");
  return { ok: true, url: `${url.origin}${path}`, localHttp: http };
}
