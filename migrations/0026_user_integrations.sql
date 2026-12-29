-- Serveurs personnels reliés au compte (Réglages › Intégrations : Jellyfin,
-- Seerr, Radarr, Sonarr), pour les retrouver sur tous les appareils. `data` contient
-- l'adresse, la clé ou le jeton et les réglages, chiffrés par le Worker avec
-- le secret INTEGRATIONS_KEY (voir worker/integrations.ts et
-- worker/secret-box.ts) : une copie de la base seule ne donne accès à aucun
-- serveur.
CREATE TABLE IF NOT EXISTS user_integrations (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, service)
);
