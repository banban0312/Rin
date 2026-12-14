-- Scheduled publishing: feeds.publish_at stores the publish time as unix seconds.
-- NULL means no schedule. A post scheduled for the future is stored with draft=1
-- and becomes visible when the cron flips draft to 0 once the time is due.

ALTER TABLE `feeds` ADD COLUMN `publish_at` INTEGER;
--> statement-breakpoint
UPDATE `info` SET `value` = '13' WHERE `key` = 'migration_version';