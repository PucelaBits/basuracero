BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS notification_delivery_history (
  subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('event','reminder','closure','manual')),
  origin TEXT NOT NULL CHECK(origin IN ('auto','admin')),
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','sent','failed','unknown','skipped')),
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  sent_at INTEGER,
  updated_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(subscription_id,kind)
);
-- Old retained contacts lost their job history in v4: do not infer dates or sends.
UPDATE notification_subscriptions SET stopped_reason='unknown' WHERE state='retained' AND stopped_reason IS NULL;
INSERT OR IGNORE INTO notification_delivery_history(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts)
SELECT j.subscription_id,j.kind,CASE WHEN j.kind='manual' THEN 'admin' ELSE 'auto' END,j.state,j.created_at,j.claimed_at,j.sent_at,
       CASE WHEN j.state='sent' THEN j.sent_at WHEN j.state='claimed' THEN j.claimed_at WHEN j.state='pending' AND j.attempts=0 THEN j.created_at ELSE NULL END,j.attempts
FROM notification_jobs j JOIN notification_subscriptions s ON s.id=j.subscription_id WHERE s.email_ciphertext IS NOT NULL;
CREATE TABLE IF NOT EXISTS notification_admin_batches (
  batch_id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  result_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_admin_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL,
  batch_id TEXT REFERENCES notification_admin_batches(batch_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(action IN ('stop','erase','match_erase','schedule_manual')),
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(batch_id,incidencia_id,action)
);
CREATE INDEX IF NOT EXISTS idx_notification_admin_events_incidence ON notification_admin_events(incidencia_id,created_at);
COMMIT;
