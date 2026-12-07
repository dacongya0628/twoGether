-- Preserve legacy events without inferring an owner or issuing receipts.
CREATE TABLE `InboxCode` (
    `code` VARCHAR(35) NOT NULL COMMENT '服务端签发的新版收件码',
    `ownerId` VARCHAR(191) NOT NULL COMMENT '所属桌面账号ID',
    PRIMARY KEY (`code`),
    UNIQUE INDEX `InboxCode_ownerId_key` (`ownerId`),
    CONSTRAINT `InboxCode_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `DesktopUser` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT = '新版网页留言收件码归属';

ALTER TABLE `InboxEvent`
    MODIFY COLUMN `code` VARCHAR(35) NOT NULL COMMENT '收件码',
    ADD COLUMN `recipientId` VARCHAR(191) NULL COMMENT '投递时的收件桌面账号ID',
    ADD COLUMN `readAt` DATETIME(3) NULL COMMENT '首次主动打开时间',
    ADD COLUMN `receiptHash` VARCHAR(64) NULL COMMENT '单条留言的查询凭据摘要',
    ADD UNIQUE INDEX `InboxEvent_receiptHash_key` (`receiptHash`);
