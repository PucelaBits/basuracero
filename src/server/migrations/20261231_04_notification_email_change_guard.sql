CREATE TRIGGER IF NOT EXISTS notification_email_change_guard AFTER UPDATE OF email_ciphertext ON notification_subscriptions
WHEN OLD.email_ciphertext IS NOT NEW.email_ciphertext
BEGIN
  UPDATE notification_subscriptions SET email_verified_at=NULL WHERE id=NEW.id AND email_verified_at IS NOT NULL;
  DELETE FROM notification_actions WHERE subscription_id=NEW.id;
END;
