import { useTranslation } from "react-i18next";
import Icon from "../../../shared/components/Icon/Icon.tsx";
import { SettingsGroup, SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import ArrSettings from "../components/ArrSettings.tsx";
import JellyfinSettings from "../components/JellyfinSettings.tsx";
import styles from "../components/Integrations.module.css";

// Réglages › Intégrations : relie le navigateur aux serveurs personnels de
// l'utilisateur (voir core/integrations/). Rien n'est enregistré côté Seancy.
export default function IntegrationsPage() {
  const { t } = useTranslation();
  return (
    <SettingsGroup
      title={t("settings.sections.integrations.title")}
      description={t("integrationsPage.lead")}
    >
      <SettingsRow wide>
        <div className={styles.notes}>
          <p>
            <Icon name="lock" /> <span>{t("integrationsPage.privacy")}</span>
          </p>
          <p>
            <Icon name="globe" /> <span>{t("integrationsPage.network")}</span>
          </p>
        </div>
      </SettingsRow>
      <JellyfinSettings />
      <ArrSettings app="radarr" />
      <ArrSettings app="sonarr" />
    </SettingsGroup>
  );
}
