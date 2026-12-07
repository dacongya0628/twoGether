ALTER TABLE `InboxCode` ADD COLUMN `imagesEnabled` BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE `InboxEvent`
    ADD COLUMN `likedAt` DATETIME(3) NULL,
    ADD COLUMN `imageKey` VARCHAR(80) NULL,
    ADD COLUMN `imageMime` VARCHAR(32) NULL,
    ADD COLUMN `imageBytes` INTEGER NULL,
    ADD COLUMN `imageWidth` INTEGER NULL,
    ADD COLUMN `imageHeight` INTEGER NULL,
    ADD COLUMN `imageExpiresAt` DATETIME(3) NULL;
CREATE UNIQUE INDEX `InboxEvent_imageKey_key` ON `InboxEvent`(`imageKey`);
CREATE INDEX `InboxEvent_imageExpiresAt_idx` ON `InboxEvent`(`imageExpiresAt`);
CREATE INDEX `InboxEvent_recipientId_type_createdAt_idx` ON `InboxEvent`(`recipientId`, `type`, `createdAt`);
