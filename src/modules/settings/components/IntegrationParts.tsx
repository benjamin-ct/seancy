import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Icon from "../../../shared/components/Icon/Icon.tsx";
import { parseServerUrl } from "../../../core/integrations/serverUrl.ts";
import accountStyles from "../../profile/components/AccountSettings.module.css";
import type { FormError } from "./integrationForm.ts";
import styles from "./Integrations.module.css";

// Éléments communs aux serveurs de Réglages › Intégrations.

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

export function TextField({ label, ...input }: TextFieldProps) {
  return (
    <label className={accountStyles.field}>
      <span>{label}</span>
      <input
        type="text"
        required
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        {...input}
      />
    </label>
  );
}

export function UrlField({
  value,
  onChange,
  port,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Port habituel du logiciel, donné en exemple. */
  port: number;
}) {
  const { t } = useTranslation();
  const parsed = parseServerUrl(value);
  return (
    <div>
      <TextField
        label={t("integrationsPage.url")}
        inputMode="url"
        placeholder={`https://… · 192.168.1.10:${port}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {parsed.ok && parsed.localHttp && (
        <p className={styles.fieldHint}>{t("integrationsPage.localHttp")}</p>
      )}
    </div>
  );
}

export function SelectField<T extends string | number>({
  label,
  value,
  options,
  onChange,
  placeholder,
  autoFocus,
}: {
  label: string;
  /** `null` : rien de choisi, `placeholder` s'affiche. */
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  return (
    <label className={accountStyles.field}>
      <span>{label}</span>
      <div className={styles.selectWrap}>
        <select
          className={styles.select}
          autoFocus={autoFocus}
          value={value ?? ""}
          onChange={(e) => {
            const picked = options.find((option) => String(option.value) === e.target.value);
            if (picked) {
              onChange(picked.value);
            }
          }}
        >
          {value === null && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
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

export function ErrorLine({ error }: { error: FormError | null }) {
  const { t } = useTranslation();
  return error ? (
    <p className={accountStyles.errorHint} role="alert">
      {t(`integrationsPage.errors.${error}`)}
    </p>
  ) : null;
}

export function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const labelId = useId();
  return (
    <div className={styles.switchRow}>
      <span id={labelId}>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        className={`${accountStyles.switch} ${checked ? accountStyles.switchOn : ""}`}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

export function ConnectedHeader({
  detail,
  url,
  onDisconnect,
  disabled,
  disconnectLabel,
}: {
  detail?: ReactNode;
  url: string;
  onDisconnect: () => void;
  disabled?: boolean;
  /** Nom complet du bouton : plusieurs « Retirer » se suivent sur la page. */
  disconnectLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.connected}>
      <div className={styles.connectedText}>
        <span className={`${accountStyles.statusPill} ${accountStyles.statusPublic}`}>
          <Icon name="check" strokeWidth={3} /> {t("integrationsPage.connected")}
        </span>
        {detail && <span className={styles.detail}>{detail}</span>}
        <span className={styles.address}>{url}</span>
      </div>
      <button
        type="button"
        className={accountStyles.secondaryBtn}
        onClick={onDisconnect}
        disabled={disabled}
        aria-label={disconnectLabel}
      >
        {t("integrationsPage.disconnect")}
      </button>
    </div>
  );
}
