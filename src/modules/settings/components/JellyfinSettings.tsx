import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLibrary } from "../../../core/context/LibraryContext.tsx";
import type { JellyfinConnection } from "../../../core/integrations/connections.ts";
import {
  connectJellyfin,
  forgetJellyfinTitles,
  logoutJellyfin,
} from "../../../core/integrations/jellyfin.ts";
import { saveIntegration, useIntegrations } from "../../../core/integrations/store.ts";
import { SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import { importFromJellyfin, type ImportResult } from "../jellyfinImport.ts";
import { errorKind } from "../../../core/integrations/request.ts";
import { ConnectedHeader, ErrorLine, TextField, UrlField } from "./IntegrationParts.tsx";
import { readServerUrl, type FormError } from "./integrationForm.ts";
import styles from "./Integrations.module.css";

function ConnectForm() {
  const { t } = useTranslation();
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function connect(e: FormEvent) {
    e.preventDefault();
    const server = readServerUrl(address);
    if ("error" in server) {
      setError(server.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const connection = await connectJellyfin(
        server.url,
        username.trim(),
        password,
        crypto.randomUUID()
      );
      saveIntegration("jellyfin", connection);
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={connect}>
      <UrlField value={address} onChange={setAddress} port={8096} />
      <TextField
        label={t("integrationsPage.username")}
        value={username}
        onChange={(e) => setUsername(e.target.value)}
      />
      {/* Pas obligatoire : un compte Jellyfin peut ne pas avoir de mot de passe. */}
      <TextField
        label={t("integrationsPage.password")}
        type="password"
        required={false}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className={accountStyles.inline}>
        <button
          type="submit"
          className={accountStyles.primaryBtn}
          disabled={busy || !address.trim() || !username.trim()}
        >
          {busy ? t("integrationsPage.connecting") : t("integrationsPage.connect")}
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}

type ImportState =
  | { step: "idle" }
  | { step: "reading" }
  | { step: "running"; done: number; total: number }
  | { step: "done"; result: ImportResult }
  | { step: "error"; error: FormError };

function ImportPanel({ connection }: { connection: JellyfinConnection }) {
  const { t } = useTranslation();
  const { watched, watchlist, importWatched } = useLibrary();
  const [state, setState] = useState<ImportState>({ step: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  // Page quittée ou serveur retiré : l'import s'arrête après le titre en cours,
  // ce qui est déjà lu est enregistré.
  useEffect(() => () => abortRef.current?.abort(), []);

  async function run() {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ step: "reading" });
    try {
      const result = await importFromJellyfin(connection, {
        library: { watched, watchlist },
        save: importWatched,
        onProgress: (done, total) => setState({ step: "running", done, total }),
        signal: controller.signal,
      });
      setState({ step: "done", result });
    } catch (err) {
      setState({ step: "error", error: errorKind(err) });
    }
  }

  if (state.step === "reading") {
    return (
      <p className={`${accountStyles.hint} ${styles.import}`} role="status">
        {t("integrationsPage.jellyfin.reading")}
      </p>
    );
  }
  if (state.step === "running") {
    const { done, total } = state;
    return (
      <div className={styles.import}>
        <div className={styles.progress}>
          <div className={styles.progressHead}>
            <span>{t("integrationsPage.jellyfin.progress", { done, total })}</span>
          </div>
          <div
            className={styles.bar}
            role="progressbar"
            aria-label={t("integrationsPage.jellyfin.import")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
          >
            <span style={{ width: `${(done / total) * 100}%` }} />
          </div>
        </div>
        <p className={accountStyles.hint}>{t("integrationsPage.jellyfin.keepOpen")}</p>
        <button
          type="button"
          className={accountStyles.secondaryBtn}
          onClick={() => abortRef.current?.abort()}
        >
          {t("integrationsPage.jellyfin.stop")}
        </button>
      </div>
    );
  }

  const result = state.step === "done" ? state.result : null;
  const summary = result
    ? [
        result.movies > 0 && t("integrationsPage.jellyfin.doneMovies", { count: result.movies }),
        result.series > 0 && t("integrationsPage.jellyfin.doneSeries", { count: result.series }),
      ].filter(Boolean)
    : [];

  return (
    <div className={styles.import}>
      <button type="button" className={accountStyles.primaryBtn} onClick={run}>
        {t("integrationsPage.jellyfin.import")}
      </button>
      <p className={accountStyles.hint}>{t("integrationsPage.jellyfin.importHint")}</p>
      {result && (
        <div role="status">
          {(summary.length > 0 || result.failed === 0) && (
            <p className={accountStyles.okHint}>
              {summary.length > 0 ? summary.join(" · ") : t("integrationsPage.jellyfin.upToDate")}
            </p>
          )}
          {result.failed > 0 && (
            <p className={accountStyles.errorHint}>
              {t("integrationsPage.jellyfin.failed", { count: result.failed })}
            </p>
          )}
        </div>
      )}
      <ErrorLine error={state.step === "error" ? state.error : null} />
    </div>
  );
}

export default function JellyfinSettings() {
  const { t } = useTranslation();
  const { jellyfin } = useIntegrations();

  function disconnect() {
    if (jellyfin) {
      // Au mieux : un serveur éteint n'empêche pas de le retirer d'ici.
      logoutJellyfin(jellyfin).catch(() => {});
      forgetJellyfinTitles();
      saveIntegration("jellyfin", undefined);
    }
  }

  return (
    <SettingsRow label="Jellyfin" description={t("integrationsPage.jellyfin.description")}>
      {jellyfin ? (
        <>
          <ConnectedHeader
            detail={t("integrationsPage.jellyfin.account", {
              server: jellyfin.serverName,
              user: jellyfin.userName,
            })}
            url={jellyfin.url}
            onDisconnect={disconnect}
            disconnectLabel={`${t("integrationsPage.disconnect")} Jellyfin`}
          />
          <ImportPanel connection={jellyfin} />
        </>
      ) : (
        <ConnectForm />
      )}
    </SettingsRow>
  );
}
