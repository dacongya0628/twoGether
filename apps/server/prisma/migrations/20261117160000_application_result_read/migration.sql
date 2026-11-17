ALTER TABLE `CharacterApplication` ADD COLUMN `resultReadAt` DATETIME(3) NULL COMMENT '用户确认阅读当前审核结果的时间';
CREATE INDEX `CharacterApplication_userId_resultReadAt_idx` ON `CharacterApplication` (`userId`, `resultReadAt`);
