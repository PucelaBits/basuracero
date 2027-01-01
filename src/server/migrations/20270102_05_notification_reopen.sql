BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS notification_reopen_capabilities (
 action_id TEXT PRIMARY KEY,
 subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
 incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
 closure_round INTEGER NOT NULL CHECK(closure_round>=1),
 closed_at TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 consumed_at INTEGER,
 new_round INTEGER,
 followup INTEGER CHECK(followup IN (0,1)),
 archived_votes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notification_reopen_capabilities_expiry ON notification_reopen_capabilities(expires_at);
CREATE INDEX IF NOT EXISTS idx_notification_reopen_capabilities_subscription ON notification_reopen_capabilities(subscription_id);
-- Consent to exactly ONE new closure in the explicitly chosen round. No new
-- reminder/event/municipal/manual permission and no replacement of old history.
CREATE TABLE IF NOT EXISTS notification_reopen_followups (
 id TEXT PRIMARY KEY,
 subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
 incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
 round INTEGER NOT NULL CHECK(round>=2),
 consented_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','sent','failed','unknown','skipped')),
 created_at INTEGER NOT NULL,
 due_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 claim_id TEXT,
 claimed_at INTEGER,
 lease_until INTEGER,
 sent_at INTEGER,
 UNIQUE(subscription_id,round)
);
CREATE INDEX IF NOT EXISTS idx_notification_reopen_followups_pending ON notification_reopen_followups(state,due_at,subscription_id);
CREATE INDEX IF NOT EXISTS idx_notification_reopen_followups_incident ON notification_reopen_followups(incidencia_id,round);
-- The old reopening trigger deletes notification_actions. Keep only a consumed
-- receipt for idempotent response until its original expiry.
CREATE TRIGGER IF NOT EXISTS notification_reopen_action_deleted AFTER DELETE ON notification_actions
BEGIN
 DELETE FROM notification_reopen_capabilities WHERE action_id=OLD.id AND consumed_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS notification_reopen_round_changed AFTER UPDATE OF ronda_resolucion ON incidencias
WHEN OLD.ronda_resolucion IS NOT NEW.ronda_resolucion
BEGIN
 DELETE FROM notification_actions WHERE incidencia_id=NEW.id;
 DELETE FROM notification_reopen_capabilities WHERE incidencia_id=NEW.id AND consumed_at IS NULL;
 UPDATE notification_reopen_followups SET state=CASE state WHEN 'claimed' THEN 'unknown' ELSE 'skipped' END,
   lease_until=NULL,updated_at=CAST(strftime('%s','now') AS INTEGER)
 WHERE incidencia_id=NEW.id AND round!=NEW.ronda_resolucion AND state IN ('pending','claimed');
END;
CREATE TRIGGER IF NOT EXISTS notification_reopen_email_changed AFTER UPDATE OF email_ciphertext ON notification_subscriptions
WHEN OLD.email_ciphertext IS NOT NEW.email_ciphertext
BEGIN
 DELETE FROM notification_reopen_capabilities WHERE subscription_id=NEW.id;
 DELETE FROM notification_reopen_followups WHERE subscription_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS notification_reopen_spam AFTER UPDATE OF estado ON incidencias
WHEN NEW.estado='spam' AND OLD.estado IS NOT NEW.estado
BEGIN
 DELETE FROM notification_reopen_capabilities WHERE incidencia_id=NEW.id;
 UPDATE notification_reopen_followups SET state=CASE state WHEN 'claimed' THEN 'unknown' ELSE 'skipped' END,
   lease_until=NULL,updated_at=CAST(strftime('%s','now') AS INTEGER)
 WHERE incidencia_id=NEW.id AND state IN ('pending','claimed');
END;
COMMIT;
