import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { requestTarget, type RequestTarget } from "../../../core/integrations/connections.ts";
import { saveIntegration, useIntegrations } from "../../../core/integrations/store.ts";
import { SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import ArrSettings from "./ArrSettings.tsx";
import SeerrSettings from "./SeerrSettings.tsx";
import styles from "./Integrations.module.css";

// Seerr en premier : un seul lien, déjà réglé.
const TARGETS: RequestTarget[] = ["seerr", "arr"];

/** Demandes faites depuis une fiche : Seerr, ou Radarr et Sonarr. Un seul des
 * deux sert ; l'autre peut rester relié, pour revenir en arrière en un geste. */
export default function RequestSettings() {
  const { t } = useTranslation();
  const name = useId();
  const integrations = useIntegrations();
  const { seerr, radarr, sonarr } = integrations;
  const used = requestTarget(integrations);
  const [shown, setShown] = useState(used);
  const title = t("integrationsPage.requests.title");

  function choose(target: RequestTarget) {
    setShown(target);
    const active = target === "seerr";
    // Sans Seerr relié, rien à enregistrer : seul ce qui est relié peut servir.
    if (seerr && seerr.active !== active) {
      saveIntegration("seerr", { ...seerr, active });
    }
  }

  return (
    <>
      <SettingsRow wide label={title} description={t("integrationsPage.requests.description")}>
        <div className={styles.targets} role="radiogroup" aria-label={title}>
          {TARGETS.map((target) => (
            <label
              key={target}
              className={`${styles.target} ${target === shown ? styles.targetOn : ""}`}
            >
              <input
                type="radio"
                name={name}
                checked={target === shown}
                onChange={() => choose(target)}
              />
              <span className={styles.targetText}>
                <span className={styles.targetName}>
                  {t(`integrationsPage.requests.${target}.name`)}
                  {target === "seerr" && (
                    <span className={styles.badge}>{t("integrationsPage.requests.advised")}</span>
                  )}
                </span>
                <span className={styles.targetHint}>
                  {t(`integrationsPage.requests.${target}.hint`)}
                </span>
              </span>
            </label>
          ))}
        </div>
        {shown !== used && (seerr || radarr || sonarr) && (
          <p className={styles.fieldHint} role="status">
            {t(`integrationsPage.requests.meanwhile.${used}`)}
          </p>
        )}
      </SettingsRow>
      {shown === "seerr" ? (
        <SeerrSettings />
      ) : (
        <>
          <ArrSettings app="radarr" />
          <ArrSettings app="sonarr" />
        </>
      )}
    </>
  );
}
