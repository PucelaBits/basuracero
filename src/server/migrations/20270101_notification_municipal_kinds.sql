BEGIN IMMEDIATE;
CREATE TABLE notification_jobs_v6 (
  id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('event','reminder','closure','manual','municipal')),
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','sent','failed','unknown','skipped')),
  created_at INTEGER NOT NULL,due_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
  claim_id TEXT,claimed_at INTEGER,lease_until INTEGER,sent_at INTEGER,UNIQUE(subscription_id,kind)
);
INSERT INTO notification_jobs_v6(id,subscription_id,kind,state,created_at,due_at,attempts,claim_id,claimed_at,lease_until,sent_at)
SELECT id,subscription_id,kind,state,created_at,due_at,attempts,claim_id,claimed_at,lease_until,sent_at FROM notification_jobs;
DROP TABLE notification_jobs;
ALTER TABLE notification_jobs_v6 RENAME TO notification_jobs;
CREATE INDEX idx_notification_jobs_pending ON notification_jobs(kind,state,due_at);
CREATE INDEX idx_notification_manual_fifo ON notification_jobs(created_at,id) WHERE kind='manual' AND state='pending';
CREATE TABLE notification_delivery_history_v6 (
 subscription_id TEXT NOT NULL REFERENCES notification_subscriptions(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('event','reminder','closure','manual','municipal')),
 origin TEXT NOT NULL CHECK(origin IN ('auto','admin')),
 state TEXT NOT NULL CHECK(state IN ('pending','claimed','sent','failed','unknown','skipped')),
 created_at INTEGER NOT NULL,claimed_at INTEGER,sent_at INTEGER,updated_at INTEGER,attempts INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(subscription_id,kind)
);
INSERT INTO notification_delivery_history_v6(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts)
SELECT subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts FROM notification_delivery_history;
DROP TABLE notification_delivery_history;
ALTER TABLE notification_delivery_history_v6 RENAME TO notification_delivery_history;
CREATE TEMP TABLE notification_municipal_fk_check(n INTEGER CHECK(n=0));
INSERT INTO notification_municipal_fk_check SELECT count(*) FROM pragma_foreign_key_check('notification_jobs');
INSERT INTO notification_municipal_fk_check SELECT count(*) FROM pragma_foreign_key_check('notification_delivery_history');
DROP TABLE notification_municipal_fk_check;
COMMIT;
