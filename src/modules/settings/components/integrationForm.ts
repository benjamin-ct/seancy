import { parseServerUrl } from "../../../core/integrations/serverUrl.ts";
import type { IntegrationErrorKind } from "../../../core/integrations/request.ts";

/** Clé du message affiché, voir integrationsPage.errors. */
export type FormError =
  IntegrationErrorKind | "invalidUrl" | "needsHttps" | "notPublic" | "notReady";

/** Adresse prête à l'emploi, ou l'erreur à afficher. */
export function readServerUrl(raw: string): { url: string } | { error: FormError } {
  const result = parseServerUrl(raw, window.location.protocol === "https:");
  if (result.ok) {
    return { url: result.url };
  }
  return { error: result.reason === "needs-https" ? "needsHttps" : "invalidUrl" };
}
