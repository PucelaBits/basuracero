ALTER TABLE notification_subscriptions ADD COLUMN manual_cooldown_days INTEGER CHECK(manual_cooldown_days IS NULL OR manual_cooldown_days>=30);
