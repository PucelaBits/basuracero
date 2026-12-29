ALTER TABLE notification_send_limits ADD COLUMN manual_claims INTEGER NOT NULL DEFAULT 0 CHECK(manual_claims>=0);
