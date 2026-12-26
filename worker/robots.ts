// robots.txt du site (servi par worker/index.ts). Logique pure, sans dépendance
// au runtime Workers : vérifiée par scripts/verify-bot-detection.ts.
//
// Chaque page de fiche (/media/…), de profil (/u/…) ou de liste (/liste/…)
// passe par le Worker (run_worker_first, wrangler.jsonc) : une requête de
// robot = une requête de Worker facturée, plus les appels /api/* de la page
// si le robot exécute le JavaScript (Googlebot : 3 pour une fiche, 8 pour
// l'accueil). Le catalogue TMDB est sans fin (titres similaires, castings,
// filmographies) : sans visiteurs réels, ce sont ces robots qui font le volume.
//
// - Previews, develop et espace admin : rien à indexer.
// - Robots d'entraînement d'IA et outils SEO : aucun apport au référencement
//   du site, exclus partout. ShapBot et ExaSearchBot ont déjà été vus en
//   rafale dans les journaux (dizaines de milliers de requêtes par jour).
// - Moteurs de recherche (Google, Bing, DuckDuckGo, Qwant…) et recherche des
//   assistants IA (OAI-SearchBot, PerplexityBot) : autorisés, hors pages
//   privées ou sans intérêt. Crawl-delay pour ceux qui le respectent (Bing,
//   Yandex, Seznam… ; Google l'ignore et règle seul son rythme).
// - Applebot : exception ciblée (option G, carte Trello mGxwbk06), il ne suit
//   pas le sitemap mais crawle en profondeur via les liens « similaires »,
//   sans gain d'indexation mesurable. Un groupe User-agent dédié ne fusionne
//   pas avec le groupe * (RFC 9309) : les Disallow communs y sont répétés.
//
// /api/ reste autorisé aux moteurs : Google en a besoin pour afficher le
// contenu des pages qu'il indexe.
import { ADMIN_HOSTNAME, isProductionHostname } from "./hostnames.ts";

/**
 * Pages exclues pour tous les robots : privées (profil, connexion, tickets),
 * sans intérêt pour un moteur (recherche), ou piège à robots (/aleatoire : des
 * titres tirés au hasard à chaque rendu, donc de nouveaux liens à explorer à
 * chaque passage).
 */
export const COMMON_DISALLOW = [
  "/profil",
  "/connexion",
  "/auth/",
  "/recherche",
  "/tickets",
  "/aleatoire",
];

/** Robots exclus de tout le site (entraînement d'IA, outils SEO, robots déjà vus en rafale). */
export const BLOCKED_BOTS = [
  // Entraînement de modèles d'IA (aucun lien avec la recherche)
  "GPTBot",
  "ClaudeBot",
  "anthropic-ai",
  "CCBot",
  "Google-Extended",
  "Applebot-Extended",
  "Bytespider",
  "Amazonbot",
  "meta-externalagent",
  "cohere-ai",
  "Diffbot",
  "AI2Bot",
  "Timpibot",
  "ImagesiftBot",
  "img2dataset",
  "omgili",
  // Outils SEO et d'analyse de liens (ce ne sont pas des moteurs de recherche)
  "AhrefsBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "BLEXBot",
  "DataForSeoBot",
  "Barkrowler",
  // Petits moteurs sans audience en France, connus pour crawler en rafale
  "SeekportBot",
  "PetalBot",
  // Vus en rafale dans les journaux du Worker
  "ShapBot",
  "ExaSearchBot",
];

/** Secondes entre deux pages pour les robots qui respectent Crawl-delay (Google l'ignore). */
export const CRAWL_DELAY_S = 10;

export function robotsTxt(origin: string, hostname: string): string {
  if (!isProductionHostname(hostname) || hostname === ADMIN_HOSTNAME) {
    return "User-agent: *\nDisallow: /\n";
  }
  const disallow = COMMON_DISALLOW.map((path) => `Disallow: ${path}`);
  return [
    ...BLOCKED_BOTS.map((bot) => `User-agent: ${bot}`),
    "Disallow: /",
    "",
    "User-agent: Applebot",
    ...disallow,
    "Disallow: /media/",
    "Disallow: /personne/",
    "Disallow: /api/tmdb/person/",
    "",
    "User-agent: *",
    ...disallow,
    `Crawl-delay: ${CRAWL_DELAY_S}`,
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
}
