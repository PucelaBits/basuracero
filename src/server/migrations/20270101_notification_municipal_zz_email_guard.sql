CREATE TRIGGER IF NOT EXISTS notification_municipal_email_guard AFTER UPDATE OF email_ciphertext ON notification_subscriptions
WHEN OLD.email_ciphertext IS NOT NEW.email_ciphertext
BEGIN
 UPDATE notification_subscriptions SET municipal_consented_at=NULL,municipal_due_at=NULL,municipal_test_override_until=NULL,municipal_cta_job_id=NULL WHERE id=NEW.id;
 UPDATE notification_jobs SET state='skipped',lease_until=NULL WHERE subscription_id=NEW.id AND kind='municipal' AND state='pending';
END;
