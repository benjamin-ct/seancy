// Serveurs personnels reliés (Réglages › Intégrations), gardés sur le compte
// pour suivre l'utilisateur d'un appareil à l'autre (migration 0027). Le Worker
// ne fait que les garder, chiffrés : c'est le navigateur qui appelle ces serveurs
// (src/core/integrations/), sauf Seerr, appelé par le Worker (seerr.ts).
import {
  cleanConnection,
  isIntegrationName,
  type AccountIntegrations,
  type IntegrationName,
  type Integrations,
} from "../src/core/integrations/connections.ts";
import { seal, unseal } from "./secret-box.ts";

function contextOf(userId: number, name: IntegrationName): string {
  return `integration:${userId}:${name}`;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function getIntegrationsForUser(
  db: D1Database,
  secret: string,
  userId: number
): Promise<AccountIntegrations> {
  const { results } = await db
    .prepare("SELECT service, data FROM user_integrations WHERE user_id = ?")
    .bind(userId)
    .all<{ service: string; data: string }>();
  const connections: Integrations = {};
  const unreadable: IntegrationName[] = [];
  for (const { service, data } of results) {
    if (!isIntegrationName(service)) {
      continue;
    }
    const text = await unseal(secret, data, contextOf(userId, service));
    const connection = text === null ? null : cleanConnection(service, parse(text));
    if (connection) {
      Object.assign(connections, { [service]: connection });
    } else {
      unreadable.push(service);
    }
  }
  return { connections, unreadable };
}

export async function setIntegrationForUser<K extends IntegrationName>(
  db: D1Database,
  secret: string,
  userId: number,
  name: K,
  connection: NonNullable<Integrations[K]>
): Promise<void> {
  const data = await seal(secret, JSON.stringify(connection), contextOf(userId, name));
  await db
    .prepare(
      `INSERT INTO user_integrations (user_id, service, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, service) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
    )
    .bind(userId, name, data, Date.now())
    .run();
}

export async function deleteIntegrationForUser(
  db: D1Database,
  userId: number,
  name: IntegrationName
): Promise<void> {
  await db
    .prepare("DELETE FROM user_integrations WHERE user_id = ? AND service = ?")
    .bind(userId, name)
    .run();
}
