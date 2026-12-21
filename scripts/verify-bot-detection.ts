// Tests unitaires de la détection des crawlers connus (worker/bots.ts) : le
// user-agent `ShapBot/0.1.0` observé dans le ticket Trello "Milliers de
// calls workers" doit être détecté, tout comme les autres bots IA/moteurs de
// recherche listés, sans faux positif sur un navigateur humain classique.
//
// Pas de framework de test dans ce repo (aucun Jest/Vitest) : script
// autonome, exécutable avec `node scripts/verify-bot-detection.ts`, sur le
// même modèle que les autres scripts verify:*.

import { detectKnownCrawler } from "../worker/bots.ts";
import { robotsTxt } from "../worker/robots.ts";

let passed = 0;
let failed = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}`);
  if (!ok) {
    console.log(`     attendu: ${JSON.stringify(expected)}`);
    console.log(`     obtenu : ${JSON.stringify(actual)}`);
  }
  ok ? passed++ : failed++;
}

function requestWithUa(ua: string | null): Request {
  return new Request("https://example.com/api/tmdb/discover/movie", {
    headers: ua ? { "user-agent": ua } : {},
  });
}

check(
  "ShapBot (cas du ticket) -> détecté",
  detectKnownCrawler(requestWithUa("Mozilla/5.0 AppleWebKit/537.36 (compatible; ShapBot/0.1.0)")),
  "shapbot"
);
check(
  "GPTBot -> détecté",
  detectKnownCrawler(requestWithUa("Mozilla/5.0 (compatible; GPTBot/1.0)")),
  "gptbot"
);
check(
  "Googlebot -> détecté",
  detectKnownCrawler(requestWithUa("Mozilla/5.0 (compatible; Googlebot/2.1)")),
  "googlebot"
);
check(
  "Navigateur humain (Chrome desktop) -> non détecté",
  detectKnownCrawler(
    requestWithUa(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36"
    )
  ),
  null
);
check("User-agent absent -> non détecté", detectKnownCrawler(requestWithUa(null)), null);
check(
  "Chrome headless qui ne masque pas son user-agent -> détecté",
  detectKnownCrawler(
    requestWithUa("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/131.0.0.0")
  ),
  "headlesschrome"
);

// robots.txt (worker/robots.ts) : groupes de la RFC 9309 tels qu'un robot les
// lit, c'est-à-dire les règles du groupe dont une ligne User-agent le nomme
// (sinon celles du groupe *).
function rulesFor(txt: string, bot: string): string[] {
  const groups: { agents: string[]; rules: string[] }[] = [];
  let current: { agents: string[]; rules: string[] } | null = null;
  for (const line of txt.split("\n")) {
    const [field, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (field === "User-agent") {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && (field === "Disallow" || field === "Crawl-delay")) {
      current.rules.push(`${field}: ${value}`);
    }
  }
  const own = groups.find((g) => g.agents.includes(bot.toLowerCase()));
  return (own ?? groups.find((g) => g.agents.includes("*")))?.rules ?? [];
}
const prod = robotsTxt("https://seancy.com", "seancy.com");
check("robots.txt : AhrefsBot exclu de tout le site", rulesFor(prod, "AhrefsBot"), ["Disallow: /"]);
check("robots.txt : GPTBot exclu de tout le site", rulesFor(prod, "GPTBot"), ["Disallow: /"]);
check("robots.txt : ShapBot exclu de tout le site", rulesFor(prod, "ShapBot"), ["Disallow: /"]);
check("robots.txt : Googlebot garde les fiches et l'API", rulesFor(prod, "Googlebot"), [
  "Disallow: /profil",
  "Disallow: /connexion",
  "Disallow: /auth/",
  "Disallow: /recherche",
  "Disallow: /tickets",
  "Disallow: /aleatoire",
  "Crawl-delay: 10",
]);
check(
  "robots.txt : /aleatoire (titres au hasard) exclu pour Googlebot",
  rulesFor(prod, "Googlebot").includes("Disallow: /aleatoire"),
  true
);
check(
  "robots.txt : Crawl-delay pour les moteurs",
  rulesFor(prod, "Bingbot").includes("Crawl-delay: 10"),
  true
);
check(
  "robots.txt : Applebot garde les pages privées exclues",
  ["Disallow: /profil", "Disallow: /media/"].every((r) => rulesFor(prod, "Applebot").includes(r)),
  true
);
check(
  "robots.txt : plan du site annoncé",
  prod.includes("Sitemap: https://seancy.com/sitemap.xml"),
  true
);
check(
  "robots.txt : espace admin jamais indexé",
  robotsTxt("https://admin.seancy.com", "admin.seancy.com"),
  "User-agent: *\nDisallow: /\n"
);
check(
  "robots.txt : develop jamais indexé",
  robotsTxt("https://x.workers.dev", "seancy-develop.creusatbenjamin.workers.dev"),
  "User-agent: *\nDisallow: /\n"
);

console.log(`\n${passed} test(s) passé(s), ${failed} échoué(s).`);
process.exit(failed > 0 ? 1 : 0);
