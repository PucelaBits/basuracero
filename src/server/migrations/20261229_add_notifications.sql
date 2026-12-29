CREATE TABLE IF NOT EXISTS notification_subscriptions (
  id TEXT PRIMARY KEY,
  incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
  email_ciphertext TEXT,
  email_fingerprint TEXT NOT NULL,
  requester_fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  consented_at INTEGER NOT NULL,
  expires_at INTEGER, -- reserved for terminal anti-abuse tombstones; no fixed contact expiry
  reminder_at INTEGER NOT NULL,
  baseline_vote_id INTEGER NOT NULL DEFAULT 0,
  policy_version TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','retained','terminal')),
  UNIQUE(incidencia_id)
);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_state ON notification_subscriptions(state,expires_at,id);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_incidence ON notification_subscriptions(incidencia_id);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_email_rate ON notification_subscriptions(email_fingerprint,created_at);
CREATE INDEX IF NOT EXISTS idx_notification_subscriptions_requester_rate ON notification_subscriptions(requester_fingerprint,created_at);
CREATE INDEX IF NOT EXISTS idx_notification_requester_retention ON notification_subscriptions(created_at) WHERE requester_fingerprint<>'';
CREATE TABLE IF NOT EXISTS notification_jobs (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('event','reminder','closure')),
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','sent','failed','unknown','skipped')),
  created_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT,
  claimed_at INTEGER,
  lease_until INTEGER,
  sent_at INTEGER,
  UNIQUE(subscription_id,kind)
);
CREATE INDEX IF NOT EXISTS idx_notification_jobs_pending ON notification_jobs(kind,state,due_at);

-- Bounded anti-abuse budget for unverified destinations, independent of subscription deletion.
CREATE TABLE IF NOT EXISTS notification_send_limits (
  email_fingerprint TEXT NOT NULL,
  hour_bucket INTEGER NOT NULL,
  claims INTEGER NOT NULL,
  PRIMARY KEY(email_fingerprint,hour_bucket)
);
CREATE INDEX IF NOT EXISTS idx_notification_send_limits_hour ON notification_send_limits(hour_bucket);

-- One scoped public response per delivered notification; never conveys author authority.
-- Survives completion of delivery until its own short expiry or opt-out.
CREATE TABLE IF NOT EXISTS notification_actions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  subscription_id TEXT NOT NULL,
  incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  choice TEXT CHECK(choice IN ('si','no'))
);
CREATE INDEX IF NOT EXISTS idx_notification_actions_expiry ON notification_actions(expires_at);
CREATE INDEX IF NOT EXISTS idx_notification_actions_subscription ON notification_actions(subscription_id);
-- Negative reports are factual observations, not votes or automatic reopening.
CREATE TABLE IF NOT EXISTS notification_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
  observed_at INTEGER NOT NULL,
  action_id TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_notification_observations_incidence ON notification_observations(incidencia_id,observed_at);
