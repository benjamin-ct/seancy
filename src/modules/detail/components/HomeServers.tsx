import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getTvdbId } from "../../../core/api/tmdb.ts";
import {
  addToArr,
  getArrStatus,
  type ArrApp,
  type ArrStatus,
} from "../../../core/integrations/arr.ts";
import {
  requestTarget,
  type ArrConnection,
  type JellyfinConnection,
  type SeerrStatus,
} from "../../../core/integrations/connections.ts";
import {
  forgetJellyfinTitles,
  getJellyfinTitles,
  jellyfinItemUrl,
  markJellyfinPlayed,
  type JellyfinTitle,
} from "../../../core/integrations/jellyfin.ts";
import { errorKind, type IntegrationErrorKind } from "../../../core/integrations/request.ts";
import { getSeerrStatus, requestOnSeerr } from "../../../core/integrations/seerr.ts";
import { useIntegrations } from "../../../core/integrations/store.ts";
import type { MediaType } from "../../../core/types/tmdb.ts";
import styles from "./HomeServers.module.css";

interface TitleProps {
  mediaType: MediaType;
  tmdbId: number;
  title: string;
}

type Loaded<T> =
  | { step: "loading" }
  | { step: "ready"; value: T }
  | { step: "error"; error: IntegrationErrorKind };

function ServerRow({
  name,
  status,
  hint,
  ok,
  children,
}: {
  name: string;
  status: ReactNode;
  hint?: ReactNode;
  ok?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={styles.row}>
      <div className={styles.text}>
        <span className={styles.name}>{name}</span>
        <span className={`${styles.status} ${ok ? styles.statusOk : ""}`} role="status">
          {status}
        </span>
        {hint && <span className={styles.hint}>{hint}</span>}
      </div>
      {children && <div className={styles.actions}>{children}</div>}
    </li>
  );
}

function RetryButton({ name, onClick }: { name: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={styles.btn}
      onClick={onClick}
      aria-label={`${t("homeServers.retry")} (${name})`}
    >
      {t("homeServers.retry")}
    </button>
  );
}

function JellyfinRow({
  connection,
  mediaType,
  tmdbId,
  title,
  watched,
}: TitleProps & { connection: JellyfinConnection; watched: boolean }) {
  const { t } = useTranslation();
  const [state, setState] = useState<Loaded<JellyfinTitle | null>>({ step: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ step: "loading" });
    getJellyfinTitles(connection)
      .then((titles) => {
        if (!cancelled) {
          const value =
            titles.find((item) => item.mediaType === mediaType && item.tmdbId === tmdbId) ?? null;
          setState({ step: "ready", value });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ step: "error", error: errorKind(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [connection, mediaType, tmdbId, reloadKey]);

  if (state.step === "loading") {
    return <ServerRow name="Jellyfin" status={t("homeServers.checking")} />;
  }
  if (state.step === "error") {
    return (
      <ServerRow name="Jellyfin" status={t(`integrationsPage.errors.${state.error}`)}>
        <RetryButton name="Jellyfin" onClick={() => setReloadKey((key) => key + 1)} />
      </ServerRow>
    );
  }
  const found = state.value;
  if (!found) {
    return <ServerRow name="Jellyfin" status={t("homeServers.missing")} />;
  }

  async function markPlayed(item: JellyfinTitle) {
    setMarking(true);
    try {
      await markJellyfinPlayed(connection, item.itemId);
      forgetJellyfinTitles();
      setState({ step: "ready", value: { ...item, played: true } });
    } catch (err) {
      setState({ step: "error", error: errorKind(err) });
    } finally {
      setMarking(false);
    }
  }

  return (
    <ServerRow
      name="Jellyfin"
      ok
      status={found.played ? t("homeServers.played") : t("homeServers.available")}
    >
      {watched && !found.played && (
        <button
          type="button"
          className={styles.btn}
          onClick={() => markPlayed(found)}
          disabled={marking}
        >
          {t("homeServers.markPlayed")}
        </button>
      )}
      <a
        className={styles.btn}
        href={jellyfinItemUrl(connection, found.itemId)}
        target="_blank"
        rel="noreferrer"
        aria-label={t("homeServers.openLabel", { title })}
      >
        {t("homeServers.open")}
      </a>
    </ServerRow>
  );
}

function SeerrRow({
  mediaType,
  tmdbId,
  userName,
}: Omit<TitleProps, "title"> & { userName: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<Loaded<SeerrStatus>>({ step: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ step: "loading" });
    getSeerrStatus(mediaType, tmdbId)
      .then((value) => !cancelled && setState({ step: "ready", value }))
      .catch((err: unknown) => !cancelled && setState({ step: "error", error: errorKind(err) }));
    return () => {
      cancelled = true;
    };
  }, [mediaType, tmdbId, reloadKey]);

  if (state.step === "loading") {
    return <ServerRow name="Seerr" status={t("homeServers.checking")} />;
  }
  if (state.step === "error") {
    // Clé et compte choisi sont refusés de la même façon par Seerr.
    const message =
      state.error === "unauthorized"
        ? t("homeServers.seerr.denied")
        : t(`integrationsPage.errors.${state.error}`);
    return (
      <ServerRow name="Seerr" status={message}>
        <RetryButton name="Seerr" onClick={() => setReloadKey((key) => key + 1)} />
      </ServerRow>
    );
  }

  async function request() {
    setRequesting(true);
    try {
      setState({ step: "ready", value: await requestOnSeerr(mediaType, tmdbId) });
    } catch (err) {
      setState({ step: "error", error: errorKind(err) });
    } finally {
      setRequesting(false);
    }
  }

  const status = state.value;
  // Série en partie disponible : Seerr ne demande que les saisons qui manquent.
  const canRequest = status === "none" || (status === "partial" && mediaType === "tv");
  return (
    <ServerRow
      name="Seerr"
      status={t(`homeServers.seerr.${status}`)}
      hint={canRequest && t("homeServers.seerr.as", { user: userName })}
      ok={status === "available" || status === "partial"}
    >
      {canRequest && (
        <button
          type="button"
          className={`${styles.btn} ${status === "none" ? styles.btnMain : ""}`}
          onClick={request}
          disabled={requesting}
        >
          {requesting
            ? t("homeServers.seerr.requesting")
            : t(`homeServers.seerr.${status === "none" ? "request" : "requestRest"}`)}
        </button>
      )}
    </ServerRow>
  );
}

/** `externalId` à `null` : série que TMDB ne relie pas à TheTVDB. */
type ArrState = Loaded<{ externalId: number | null; status: ArrStatus | null }>;

function ArrRow({
  app,
  connection,
  tmdbId,
}: {
  app: ArrApp;
  connection: ArrConnection;
  tmdbId: number;
}) {
  const { t } = useTranslation();
  const name = app === "radarr" ? "Radarr" : "Sonarr";
  const [state, setState] = useState<ArrState>({ step: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ step: "loading" });
    (async () => {
      const externalId = app === "radarr" ? tmdbId : await getTvdbId(tmdbId);
      const status = externalId === null ? null : await getArrStatus(app, connection, externalId);
      return { externalId, status };
    })()
      .then((value) => !cancelled && setState({ step: "ready", value }))
      .catch((err: unknown) => !cancelled && setState({ step: "error", error: errorKind(err) }));
    return () => {
      cancelled = true;
    };
  }, [app, connection, tmdbId, reloadKey]);

  if (state.step === "loading") {
    return <ServerRow name={name} status={t("homeServers.checking")} />;
  }
  if (state.step === "error") {
    return (
      <ServerRow name={name} status={t(`integrationsPage.errors.${state.error}`)}>
        <RetryButton name={name} onClick={() => setReloadKey((key) => key + 1)} />
      </ServerRow>
    );
  }

  const { externalId, status } = state.value;
  if (externalId === null) {
    return <ServerRow name={name} status={t("homeServers.noTvdb")} />;
  }

  async function add(id: number) {
    setAdding(true);
    try {
      const added = await addToArr(app, connection, id);
      setState({ step: "ready", value: { externalId: id, status: added } });
    } catch (err) {
      setState({ step: "error", error: errorKind(err) });
    } finally {
      setAdding(false);
    }
  }

  if (!status) {
    return (
      <ServerRow name={name} status={t("homeServers.absent")}>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnMain}`}
          onClick={() => add(externalId)}
          disabled={adding}
        >
          {adding ? t("homeServers.adding") : t("homeServers.add", { app: name })}
        </button>
      </ServerRow>
    );
  }

  const complete = status.total > 0 && status.files >= status.total;
  const label = complete
    ? t("homeServers.downloaded")
    : status.files > 0
      ? t("homeServers.episodes", { files: status.files, total: status.total })
      : status.monitored
        ? t("homeServers.waiting")
        : t("homeServers.notMonitored");
  return <ServerRow name={name} status={label} ok={complete} />;
}

// « Sur vos serveurs » : état du titre sur les serveurs personnels reliés dans
// Réglages › Intégrations. Rien n'est affiché, ni demandé, sans serveur relié.
export default function HomeServers({
  mediaType,
  tmdbId,
  title,
  watched,
  className,
}: TitleProps & { watched: boolean; className?: string }) {
  const { t } = useTranslation();
  const integrations = useIntegrations();
  const app: ArrApp = mediaType === "movie" ? "radarr" : "sonarr";
  const { jellyfin } = integrations;
  // Un seul des deux reçoit les demandes, même si tout est relié.
  const viaSeerr = requestTarget(integrations) === "seerr";
  const seerr = viaSeerr ? integrations.seerr : undefined;
  const arr = viaSeerr ? undefined : integrations[app];
  // Lignes propres à chaque titre : une réponse tardive (ajout, marquer vu) ne
  // s'affiche pas sur la fiche ouverte entre-temps.
  const titleKey = `${mediaType}:${tmdbId}`;

  if (!jellyfin && !seerr && !arr) {
    return null;
  }
  return (
    <section className={className ? `${styles.section} ${className}` : styles.section}>
      <h2 className={styles.title}>{t("homeServers.title")}</h2>
      <ul className={styles.list}>
        {jellyfin && (
          <JellyfinRow
            key={titleKey}
            connection={jellyfin}
            mediaType={mediaType}
            tmdbId={tmdbId}
            title={title}
            watched={watched}
          />
        )}
        {seerr && (
          <SeerrRow
            key={`seerr:${titleKey}`}
            mediaType={mediaType}
            tmdbId={tmdbId}
            userName={seerr.userName}
          />
        )}
        {arr && <ArrRow key={`${app}:${titleKey}`} app={app} connection={arr} tmdbId={tmdbId} />}
      </ul>
    </section>
  );
}
