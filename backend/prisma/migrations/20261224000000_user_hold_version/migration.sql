-- User: a counter raised by every new hold, so simultaneous holds conflict.
-- Additive with a default, so the previous release keeps working.
ALTER TABLE `User` ADD COLUMN `holdVersion` INTEGER NOT NULL DEFAULT 0;
