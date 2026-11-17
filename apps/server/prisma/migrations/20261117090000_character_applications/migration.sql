ALTER TABLE `ContentCharacter` ADD COLUMN `accessMode` VARCHAR(16) NOT NULL DEFAULT 'public' COMMENT '开放范围：public公开、request可申请、invite仅邀请';
UPDATE `ContentCharacter` SET `accessMode` = 'invite' WHERE `restricted` = true;

CREATE TABLE `CharacterApplication` (
  `id` VARCHAR(191) NOT NULL COMMENT '申请标识',
  `userId` VARCHAR(191) NOT NULL COMMENT '自动用户标识',
  `characterId` VARCHAR(40) NOT NULL COMMENT '角色标识',
  `reason` VARCHAR(500) NOT NULL COMMENT '申请说明',
  `status` VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT 'pending待审核、approved已通过、rejected已拒绝',
  `reviewNote` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '审核备注',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次申请时间',
  `updatedAt` DATETIME(3) NOT NULL COMMENT '最近申请或审核时间',
  `reviewedAt` DATETIME(3) NULL COMMENT '审核时间',
  UNIQUE INDEX `CharacterApplication_userId_characterId_key` (`userId`, `characterId`),
  INDEX `CharacterApplication_status_updatedAt_idx` (`status`, `updatedAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `CharacterApplication_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `DesktopUser` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT='角色授权申请';

CREATE TABLE `CharacterInvite` (
  `characterId` VARCHAR(40) NOT NULL COMMENT '角色标识',
  `codeHash` VARCHAR(64) NOT NULL COMMENT '邀请码SHA256摘要，不保存明文',
  `updatedAt` DATETIME(3) NOT NULL COMMENT '生成或轮换时间',
  UNIQUE INDEX `CharacterInvite_codeHash_key` (`codeHash`),
  PRIMARY KEY (`characterId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT='角色邀请入口';
