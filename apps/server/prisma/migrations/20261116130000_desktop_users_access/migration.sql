ALTER TABLE `ContentCharacter` ADD COLUMN `restricted` BOOLEAN NOT NULL DEFAULT false COMMENT '是否仅向授权用户开放';

CREATE TABLE `DesktopUser` (
  `id` VARCHAR(191) NOT NULL COMMENT '桌面用户ID',
  `code` VARCHAR(12) NOT NULL COMMENT '公开用户码，不能用于身份认证',
  `nickname` VARCHAR(20) NOT NULL COMMENT '用户昵称',
  `secretHash` VARCHAR(64) NOT NULL COMMENT '自动身份凭据SHA256，不保存原始凭据',
  `enabled` BOOLEAN NOT NULL DEFAULT true COMMENT '是否允许访问受限资源',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '首次登记时间',
  `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '最近自动识别时间',
  UNIQUE INDEX `DesktopUser_code_key` (`code`),
  UNIQUE INDEX `DesktopUser_secretHash_key` (`secretHash`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT '自动登记的桌面用户';

CREATE TABLE `CharacterGrant` (
  `userId` VARCHAR(191) NOT NULL COMMENT '桌面用户ID',
  `characterId` VARCHAR(40) NOT NULL COMMENT '授权角色标识',
  PRIMARY KEY (`userId`, `characterId`),
  CONSTRAINT `CharacterGrant_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `DesktopUser` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT '桌面用户角色授权';
