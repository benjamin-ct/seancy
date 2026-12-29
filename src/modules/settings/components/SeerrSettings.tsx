import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { errorKind } from "../../../core/integrations/request.ts";
import { checkSeerr } from "../../../core/integrations/seerr.ts";
import { parsePublicServerUrl } from "../../../core/integrations/serverUrl.ts";
import { saveIntegration, useIntegrations } from "../../../core/integrations/store.ts";
import { SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import { ConnectedHeader, ErrorLine, TextField } from "./IntegrationParts.tsx";
import type { FormError } from "./integrationForm.ts";
import styles from "./Integrations.module.css";

function ConnectForm() {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function connect(e: FormEvent) {
    e.preventDefault();
    const server = parsePublicServerUrl(address);
    if (!server.ok) {
      setError(server.reason === "invalid" ? "invalidUrl" : "notPublic");
      return;
    }
    setBusy(true);
    setError(null);
    const connection = { url: server.url, apiKey: apiKey.trim() };
    try {
      await checkSeerr(connection);
      saveIntegration("seerr", connection);
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={connect}>
      <TextField
        label={t("integrationsPage.url")}
        inputMode="url"
        placeholder="https://…"
        value={address}
        onChange={(e) => setAddress(e.target.value)}
      />
      <TextField
        label={t("integrationsPage.apiKey")}
        type="password"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
      <div className={accountStyles.inline}>
        <button
          type="submit"
          className={accountStyles.primaryBtn}
          disabled={busy || !address.trim() || !apiKey.trim()}
        >
          {busy ? t("integrationsPage.connecting") : t("integrationsPage.connect")}
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}

/** Seerr : un seul lien pour les films et les séries, sans réglage à refaire ici. */
export default function SeerrSettings() {
  const { t } = useTranslation();
  const { seerr } = useIntegrations();
  return (
    <SettingsRow label="Seerr" description={t("integrationsPage.seerr.description")}>
      {seerr ? (
        <>
          <ConnectedHeader
            url={seerr.url}
            onDisconnect={() => saveIntegration("seerr", undefined)}
            disconnectLabel={`${t("integrationsPage.disconnect")} Seerr`}
          />
          <p className={styles.fieldHint}>{t("integrationsPage.seerr.connectedHint")}</p>
        </>
      ) : (
        <ConnectForm />
      )}
    </SettingsRow>
  );
}
