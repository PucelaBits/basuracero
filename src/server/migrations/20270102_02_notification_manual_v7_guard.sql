CREATE TRIGGER IF NOT EXISTS notification_manual_v7_guard
AFTER UPDATE OF email_ciphertext,manual_policy_version ON notification_subscriptions
WHEN NEW.manual_v7_cooldown_days IS NOT NULL AND (OLD.email_ciphertext IS NOT NEW.email_ciphertext OR NEW.manual_policy_version IS NOT 'v7-manual-extra')
BEGIN
  UPDATE notification_subscriptions SET manual_v7_cooldown_days=NULL WHERE id=NEW.id;
END;
