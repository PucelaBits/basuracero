-- A committed rebuild without its migration marker can safely run again.
BEGIN IMMEDIATE;
CREATE TABLE notification_jobs_v5 (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('event','reminder','closure','manual')),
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
INSERT INTO notification_jobs_v5(id,subscription_id,kind,state,created_at,due_at,attempts,claim_id,claimed_at,lease_until,sent_at)
SELECT id,subscription_id,kind,state,created_at,due_at,attempts,claim_id,claimed_at,lease_until,sent_at FROM notification_jobs;
DROP TABLE notification_jobs;
ALTER TABLE notification_jobs_v5 RENAME TO notification_jobs;
CREATE INDEX idx_notification_jobs_pending ON notification_jobs(kind,state,due_at);
CREATE INDEX idx_notification_manual_fifo ON notification_jobs(created_at,id) WHERE kind='manual' AND state='pending';
CREATE TEMP TABLE notification_migration_fk_check (n INTEGER CHECK(n=0));
INSERT INTO notification_migration_fk_check SELECT count(*) FROM pragma_foreign_key_check('notification_jobs');
DROP TABLE notification_migration_fk_check;
COMMIT;
