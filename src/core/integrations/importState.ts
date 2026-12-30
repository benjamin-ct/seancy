// Import Jellyfin en cours : mené par core/context/JellyfinImport.tsx, monté
// pour toute l'app, montré par Réglages › Intégrations. Hors de React pour que
// ni l'un ni l'autre ne pèse sur le premier chargement de Seancy.
import { useSyncExternalStore } from "react";
import type { ImportResult } from "./jellyfinImport.ts";
import type { IntegrationErrorKind } from "./request.ts";

export type JellyfinImportState =
  | { step: "idle" }
  | { step: "reading" }
  | { step: "running"; done: number; total: number }
  | { step: "done"; result: ImportResult }
  | { step: "error"; error: IntegrationErrorKind };

interface ImportControls {
  start: () => void;
  stop: () => void;
}

let state: JellyfinImportState = { step: "idle" };
let controls: ImportControls | null = null;
const listeners = new Set<() => void>();

export function setJellyfinImportState(next: JellyfinImportState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

/** `null` : plus personne pour mener un import (déconnexion). */
export function setJellyfinImportControls(next: ImportControls | null): void {
  controls = next;
}

export function startJellyfinImport(): void {
  controls?.start();
}

export function stopJellyfinImport(): void {
  controls?.stop();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useJellyfinImportState(): JellyfinImportState {
  return useSyncExternalStore(subscribe, () => state);
}
