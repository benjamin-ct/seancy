import { useTranslation } from "react-i18next";
import { logoUrl } from "../../../core/api/tmdb.ts";
import { useFavoriteProviders } from "../../../core/context/FavoriteProvidersContext.tsx";
import type {
  Network,
  RegionWatchProviders,
  WatchProviderEntry,
} from "../../../core/types/tmdb.ts";
import styles from "./WhereToWatch.module.css";

interface WhereToWatchProps {
  providers: RegionWatchProviders | null;
  /** Diffuseurs d'origine (séries uniquement), voir le repli plus bas. */
  networks?: Network[];
  regionName: string | null;
  className?: string;
}

// « Où le voir » (nouvelle DA) : deux groupes, « En abonnement » et
// « Location ou achat » (une plateforme qui loue ET vend n'apparaît qu'une
// fois), avec un badge « Chez vous » sur les plateformes de l'utilisateur.
//
// Série sans aucune plateforme connue dans la région (JustWatch a souvent du
// retard sur une nouveauté) : repli sur le diffuseur d'origine donné par TMDB
// (`networks`), présenté comme tel. Il peut être différent dans la région de
// l'utilisateur : jamais de plateforme locale devinée à partir de lui.
export default function WhereToWatch({
  providers,
  networks,
  regionName,
  className,
}: WhereToWatchProps) {
  const { t } = useTranslation();
  const { isFavoriteProvider } = useFavoriteProviders();

  const flatrate = providers?.flatrate ?? [];
  const seen = new Set<number>();
  const rentOrBuy = [...(providers?.rent ?? []), ...(providers?.buy ?? [])].filter((p) => {
    if (seen.has(p.provider_id)) {
      return false;
    }
    seen.add(p.provider_id);
    return true;
  });
  const noProvider = flatrate.length === 0 && rentOrBuy.length === 0;
  const broadcasters = noProvider ? (networks ?? []).filter((n) => n.name) : [];

  function group(label: string, items: WatchProviderEntry[]) {
    if (items.length === 0) {
      return null;
    }
    // Les plateformes de l'utilisateur d'abord, en gardant l'ordre TMDB.
    const sorted = [
      ...items.filter((p) => isFavoriteProvider(p.provider_id)),
      ...items.filter((p) => !isFavoriteProvider(p.provider_id)),
    ];
    return (
      <div className={styles.group}>
        <h3 className={styles.groupTitle}>{label}</h3>
        <ul className={styles.list}>
          {sorted.map((p) => (
            <li
              key={p.provider_id}
              className={`${styles.provider} ${isFavoriteProvider(p.provider_id) ? styles.providerYours : ""}`}
            >
              <img
                src={logoUrl(p.logo_path) ?? undefined}
                alt=""
                className={styles.logo}
                loading="lazy"
                decoding="async"
              />
              <span className={styles.name}>{p.provider_name}</span>
              {isFavoriteProvider(p.provider_id) && (
                <span className={styles.yours}>{t("detailPage.yourPlatform")}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <section className={className ? `${styles.section} ${className}` : styles.section}>
      <h2 className={styles.title}>
        {t("detailPage.whereToWatch")}
        {regionName && (
          <span className={styles.region}>
            {t("detailPage.whereToWatchSource", { region: regionName })}
          </span>
        )}
      </h2>
      {broadcasters.length > 0 ? (
        <>
          <p className={`${styles.empty} ${styles.emptyLead}`}>
            {regionName
              ? t("detailPage.noKnownPlatform", { region: regionName })
              : t("detailPage.noKnownPlatformGeneric")}
          </p>
          <div className={styles.group}>
            <h3 className={styles.groupTitle}>{t("detailPage.originalBroadcaster")}</h3>
            <ul className={styles.list}>
              {broadcasters.map((n) => (
                <li
                  key={n.id}
                  className={`${styles.provider} ${n.logo_path ? "" : styles.providerTextOnly}`}
                >
                  {n.logo_path && (
                    <img
                      src={logoUrl(n.logo_path, "w154") ?? undefined}
                      alt=""
                      className={styles.networkLogo}
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <span className={styles.name}>{n.name}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : noProvider ? (
        <p className={styles.empty}>
          {regionName
            ? t("providerBadges.unavailable", { region: regionName })
            : t("providerBadges.unavailableGeneric")}
        </p>
      ) : (
        <>
          {group(t("detailPage.subscription"), flatrate)}
          {group(t("detailPage.rentOrBuy"), rentOrBuy)}
        </>
      )}
      <p className={styles.note}>
        {broadcasters.length > 0
          ? t("detailPage.originalBroadcasterNote")
          : t("detailPage.noStreamingNote")}
        {providers?.link && (
          <>
            {" "}
            <a href={providers.link} target="_blank" rel="noreferrer">
              {t("providerBadges.justwatchLink")}
            </a>
          </>
        )}
      </p>
    </section>
  );
}
