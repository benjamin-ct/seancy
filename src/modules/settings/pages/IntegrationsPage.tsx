import { useState } from "react";
import { useTranslation } from "react-i18next";
import { syncIntegrations } from "../../../core/integrations/accountSync.ts";
import { useAccountSyncStatus, useIntegrations } from "../../../core/integrations/store.ts";
import Icon from "../../../shared/components/Icon/Icon.tsx";
import { Loading } from "../../../shared/components/index.ts";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import { SettingsGroup, SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import ArrSettings from "../components/ArrSettings.tsx";
import JellyfinSettings from "../components/JellyfinSettings.tsx";
import SeerrSettings from "../components/SeerrSettings.tsx";
import styles from "../components/Integrations.module.css";

function SyncNotice() {
  const { t } = useTranslation();
  const status = useAccountSyncStatus();
  const [retrying, setRetrying] = useState(false);

  if (status !== "failed" && status !== "unavailable") {
    return null;
  }
  return (
    <div className={styles.syncNotice} role="status">
      <p className={accountStyles.errorHint}>{t(`integrationsPage.sync.${status}`)}</p>
      <button
        type="button"
        className={accountStyles.secondaryBtn}
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          void syncIntegrations().finally(() => setRetrying(false));
        }}
      >
        {t("integrationsPage.sync.retry")}
      </button>
    </div>
  );
}

// Réglages › Intégrations : relie le navigateur aux serveurs personnels de
// l'utilisateur, enregistrés sur son compte (voir core/integrations/).
export default function IntegrationsPage() {
  const { t } = useTranslation();
  const connected = Object.keys(useIntegrations()).length > 0;
  // Nouvel appareil : pas de formulaire vide avant de savoir ce que le compte contient.
  const syncStatus = useAccountSyncStatus();
  if (syncStatus === "starting" && !connected) {
    return <Loading />;
  }
  return (
    <SettingsGroup
      title={t("settings.sections.integrations.title")}
      description={t("integrationsPage.lead")}
    >
      <SettingsRow wide>
        <div className={styles.notes}>
          {syncStatus !== "unavailable" && (
            <p>
              <Icon name="lock" /> <span>{t("integrationsPage.privacy")}</span>
            </p>
          )}
          <p>
            <Icon name="globe" /> <span>{t("integrationsPage.network")}</span>
          </p>
        </div>
        <SyncNotice />
      </SettingsRow>
      <JellyfinSettings />
      <SeerrSettings />
      <ArrSettings app="radarr" />
      <ArrSettings app="sonarr" />
    </SettingsGroup>
  );
}
