import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type {
  SeerrConnection,
  SeerrServer,
  SeerrUser,
} from "../../../core/integrations/connections.ts";
import { errorKind } from "../../../core/integrations/request.ts";
import { checkSeerr, listSeerrUsers } from "../../../core/integrations/seerr.ts";
import { parsePublicServerUrl } from "../../../core/integrations/serverUrl.ts";
import { saveIntegration, useIntegrations } from "../../../core/integrations/store.ts";
import { SettingsRow } from "../../profile/components/SettingsGroup.tsx";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import { ConnectedHeader, ErrorLine, SelectField, TextField } from "./IntegrationParts.tsx";
import type { FormError } from "./integrationForm.ts";
import styles from "./Integrations.module.css";

/** Serveur qui vient de répondre, avec ses comptes. */
interface FoundServer {
  server: SeerrServer;
  users: SeerrUser[];
}

/** Première étape : l'adresse et la clé, essayées en lisant les comptes de Seerr. */
function ServerForm({
  draft,
  onFound,
}: {
  /** Déjà saisi : on revient de la deuxième étape. */
  draft: SeerrServer | null;
  onFound: (found: FoundServer) => void;
}) {
  const { t } = useTranslation();
  const [address, setAddress] = useState(draft?.url ?? "");
  const [apiKey, setApiKey] = useState(draft?.apiKey ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = parsePublicServerUrl(address);
    if (!parsed.ok) {
      setError(parsed.reason === "invalid" ? "invalidUrl" : "notPublic");
      return;
    }
    setBusy(true);
    setError(null);
    const server = { url: parsed.url, apiKey: apiKey.trim() };
    try {
      onFound({ server, users: await listSeerrUsers(server) });
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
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
          {busy ? t("integrationsPage.connecting") : t("integrationsPage.seerr.test")}
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}

/** Deuxième étape, ou changement de compte : dire qui on est dans Seerr. */
function UserForm({
  found: { server, users },
  current,
  onSaved,
  onCancel,
}: {
  found: FoundServer;
  /** Compte déjà choisi, `null` pour un serveur pas encore relié. */
  current: SeerrConnection | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [user, setUser] = useState<SeerrUser | null>(
    () => users.find(({ id }) => id === current?.userId) ?? (users.length === 1 ? users[0] : null)
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      return;
    }
    setBusy(true);
    setError(null);
    const connection = { ...server, userId: user.id, userName: user.name, active: true };
    try {
      await checkSeerr(connection);
      saveIntegration("seerr", connection);
      onSaved();
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <div>
        {!current && (
          <p className={`${accountStyles.okHint} ${styles.found}`} role="status">
            {t("integrationsPage.seerr.found")}
          </p>
        )}
        {/* L'étape précédente vient de disparaître : le focus suit. */}
        <SelectField
          autoFocus
          label={t("integrationsPage.seerr.who")}
          placeholder={t("integrationsPage.seerr.pick")}
          value={user?.id ?? null}
          options={users.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(id) => setUser(users.find((candidate) => candidate.id === id) ?? null)}
        />
        <p className={styles.fieldHint}>{t("integrationsPage.seerr.whoHint")}</p>
      </div>
      <div className={accountStyles.inline}>
        <button type="submit" className={accountStyles.primaryBtn} disabled={busy || !user}>
          {busy
            ? t("integrationsPage.connecting")
            : t(`integrationsPage.${current ? "seerr.save" : "connect"}`)}
        </button>
        <button type="button" className={accountStyles.secondaryBtn} onClick={onCancel}>
          {t(`integrationsPage.seerr.${current ? "cancel" : "back"}`)}
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}

function ConnectedPanel({
  connection,
  onFound,
}: {
  connection: SeerrConnection;
  onFound: (found: FoundServer) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);

  async function changeUser() {
    setBusy(true);
    setError(null);
    const server = { url: connection.url, apiKey: connection.apiKey };
    try {
      onFound({ server, users: await listSeerrUsers(server) });
    } catch (err) {
      setError(errorKind(err));
      setBusy(false);
    }
  }

  return (
    <>
      <ConnectedHeader
        detail={t("integrationsPage.seerr.account", { user: connection.userName })}
        url={connection.url}
        onDisconnect={() => saveIntegration("seerr", undefined)}
        disconnectLabel={`${t("integrationsPage.disconnect")} Seerr`}
      />
      <div className={styles.options}>
        <p className={accountStyles.hint}>
          {t("integrationsPage.seerr.connectedHint", { user: connection.userName })}
        </p>
        <div className={accountStyles.inline}>
          <button
            type="button"
            className={accountStyles.secondaryBtn}
            onClick={changeUser}
            disabled={busy}
          >
            {busy ? t("integrationsPage.connecting") : t("integrationsPage.seerr.change")}
          </button>
        </div>
        <ErrorLine error={error} />
      </div>
    </>
  );
}

/** Seerr : un seul lien pour les films et les séries, et le compte de Seerr au
 * nom duquel les demandes sont faites. */
export default function SeerrSettings() {
  const { t } = useTranslation();
  const { seerr } = useIntegrations();
  const [found, setFound] = useState<FoundServer | null>(null);
  const [draft, setDraft] = useState<SeerrServer | null>(null);

  function content() {
    if (found) {
      return (
        <UserForm
          found={found}
          current={seerr ?? null}
          onSaved={() => {
            setFound(null);
            setDraft(null);
          }}
          onCancel={() => {
            setDraft(found.server);
            setFound(null);
          }}
        />
      );
    }
    return seerr ? (
      <ConnectedPanel connection={seerr} onFound={setFound} />
    ) : (
      <ServerForm draft={draft} onFound={setFound} />
    );
  }

  return (
    <SettingsRow label="Seerr" description={t("integrationsPage.seerr.description")}>
      {content()}
    </SettingsRow>
  );
}
