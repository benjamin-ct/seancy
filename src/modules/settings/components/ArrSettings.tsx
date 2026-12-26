import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import Icon from "../../../shared/components/Icon/Icon.tsx";
import { loadArrChoices, type ArrApp, type ArrChoices } from "../../../core/integrations/arr.ts";
import {
  SONARR_MONITOR_OPTIONS,
  type ArrConnection,
  type SonarrMonitor,
} from "../../../core/integrations/connections.ts";
import { saveIntegration, useIntegrations } from "../../../core/integrations/store.ts";
import { SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import { errorKind } from "../../../core/integrations/request.ts";
import { ConnectedHeader, ErrorLine, TextField, UrlField } from "./IntegrationParts.tsx";
import { readServerUrl, type FormError } from "./integrationForm.ts";
import styles from "./Integrations.module.css";

const LABELS: Record<ArrApp, { name: string; port: number }> = {
  radarr: { name: "Radarr", port: 7878 },
  sonarr: { name: "Sonarr", port: 8989 },
};

function ConnectForm({
  app,
  onConnected,
}: {
  app: ArrApp;
  onConnected: (choices: ArrChoices) => void;
}) {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function connect(e: FormEvent) {
    e.preventDefault();
    const parsed = readServerUrl(address);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    const server = { url: parsed.url, apiKey: apiKey.trim() };
    try {
      const choices = await loadArrChoices(app, server);
      const [profile] = choices.qualityProfiles;
      const [folder] = choices.rootFolders;
      if (!profile || !folder) {
        setError("notReady");
        setBusy(false);
        return;
      }
      onConnected(choices);
      saveIntegration(app, {
        ...server,
        qualityProfileId: profile.id,
        rootFolderPath: folder,
        searchOnAdd: true,
        monitor: "all",
      });
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={connect}>
      <UrlField value={address} onChange={setAddress} port={LABELS[app].port} />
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

function SelectField<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className={accountStyles.field}>
      <span>{label}</span>
      <div className={styles.selectWrap}>
        <select
          className={styles.select}
          value={value}
          onChange={(e) => {
            const picked = options.find((option) => String(option.value) === e.target.value);
            if (picked) {
              onChange(picked.value);
            }
          }}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={16} />
      </div>
    </label>
  );
}

function AddOptions({
  app,
  connection,
  initialChoices,
}: {
  app: ArrApp;
  connection: ArrConnection;
  /** Déjà lus à la connexion ; relus à chaque autre ouverture de la page. */
  initialChoices: ArrChoices | null;
}) {
  const { t } = useTranslation();
  const switchId = useId();
  const [choices, setChoices] = useState(initialChoices);
  const [error, setError] = useState<FormError | null>(null);
  const { url, apiKey } = connection;

  useEffect(() => {
    if (choices) {
      return;
    }
    let cancelled = false;
    loadArrChoices(app, { url, apiKey })
      .then((loaded) => !cancelled && setChoices(loaded))
      .catch((err: unknown) => !cancelled && setError(errorKind(err)));
    return () => {
      cancelled = true;
    };
  }, [app, url, apiKey, choices]);

  function update(change: Partial<ArrConnection>) {
    saveIntegration(app, { ...connection, ...change });
  }

  return (
    <div className={styles.options}>
      <ErrorLine error={error} />
      {choices && (
        <>
          <SelectField
            label={t("integrationsPage.qualityProfile")}
            value={connection.qualityProfileId}
            options={choices.qualityProfiles.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(qualityProfileId) => update({ qualityProfileId })}
          />
          <SelectField
            label={t("integrationsPage.rootFolder")}
            value={connection.rootFolderPath}
            options={choices.rootFolders.map((path) => ({ value: path, label: path }))}
            onChange={(rootFolderPath) => update({ rootFolderPath })}
          />
        </>
      )}
      {app === "sonarr" && (
        <SelectField<SonarrMonitor>
          label={t("integrationsPage.monitor")}
          value={connection.monitor}
          options={SONARR_MONITOR_OPTIONS.map((value) => ({
            value,
            label: t(`integrationsPage.monitorOptions.${value}`),
          }))}
          onChange={(monitor) => update({ monitor })}
        />
      )}
      <div className={styles.switchRow}>
        <span id={switchId}>{t("integrationsPage.searchOnAdd")}</span>
        <button
          type="button"
          role="switch"
          aria-checked={connection.searchOnAdd}
          aria-labelledby={switchId}
          className={`${accountStyles.switch} ${connection.searchOnAdd ? accountStyles.switchOn : ""}`}
          onClick={() => update({ searchOnAdd: !connection.searchOnAdd })}
        />
      </div>
    </div>
  );
}

/** Radarr ou Sonarr : même API, mêmes réglages (plus le suivi des épisodes). */
export default function ArrSettings({ app }: { app: ArrApp }) {
  const { t } = useTranslation();
  const connection = useIntegrations()[app];
  const [choices, setChoices] = useState<ArrChoices | null>(null);
  const { name } = LABELS[app];

  return (
    <SettingsRow label={name} description={t(`integrationsPage.${app}.description`)}>
      {connection ? (
        <>
          <ConnectedHeader
            url={connection.url}
            onDisconnect={() => {
              setChoices(null);
              saveIntegration(app, undefined);
            }}
            disconnectLabel={`${t("integrationsPage.disconnect")} ${name}`}
          />
          <AddOptions app={app} connection={connection} initialChoices={choices} />
        </>
      ) : (
        <ConnectForm app={app} onConnected={setChoices} />
      )}
    </SettingsRow>
  );
}
