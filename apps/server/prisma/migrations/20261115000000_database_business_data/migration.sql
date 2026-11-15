-- CreateTable
CREATE TABLE `AdminAccount` (
    `id` INTEGER NOT NULL,
    `username` VARCHAR(80) NOT NULL,
    `passwordHash` VARCHAR(64) NOT NULL,
    `salt` VARCHAR(128) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AdminAccount_username_key`(`username`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SiteSettings` (
    `id` INTEGER NOT NULL,
    `initialized` BOOLEAN NOT NULL DEFAULT false,
    `contentRevision` VARCHAR(191) NOT NULL DEFAULT 'builtin',
    `instructions` TEXT NOT NULL,
    `developerName` VARCHAR(80) NOT NULL,
    `developerEmail` VARCHAR(254) NOT NULL,
    `wechatQr` TEXT NOT NULL,
    `qqQr` TEXT NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ContentCharacter` (
    `stage` VARCHAR(16) NOT NULL,
    `id` VARCHAR(40) NOT NULL,
    `name` VARCHAR(40) NOT NULL,
    `gender` VARCHAR(16) NOT NULL,
    `enabled` BOOLEAN NOT NULL,
    `defaultActionId` VARCHAR(40) NULL,
    `sortOrder` INTEGER NOT NULL,

    PRIMARY KEY (`stage`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ContentAction` (
    `stage` VARCHAR(16) NOT NULL,
    `characterId` VARCHAR(40) NOT NULL,
    `id` VARCHAR(40) NOT NULL,
    `name` VARCHAR(40) NOT NULL,
    `fps` INTEGER NOT NULL,
    `loop` BOOLEAN NOT NULL,
    `enabled` BOOLEAN NOT NULL,
    `sha256` VARCHAR(64) NOT NULL,
    `url` TEXT NOT NULL,
    `preview` TEXT NOT NULL,
    `frameCount` INTEGER NOT NULL,
    `sortOrder` INTEGER NOT NULL,

    PRIMARY KEY (`stage`, `characterId`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DesktopRelease` (
    `id` VARCHAR(64) NOT NULL,
    `version` VARCHAR(30) NOT NULL,
    `platform` VARCHAR(40) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `notes` TEXT NOT NULL,
    `url` TEXT NOT NULL,
    `signature` TEXT NOT NULL,
    `installerUrl` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `publishedAt` DATETIME(3) NULL,
    `sortOrder` INTEGER NOT NULL,

    INDEX `DesktopRelease_version_platform_idx`(`version`, `platform`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DesktopUpdate` (
    `id` INTEGER NOT NULL,
    `version` VARCHAR(30) NOT NULL,
    `title` VARCHAR(120) NULL,
    `notes` TEXT NOT NULL,
    `publishedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DesktopUpdateArtifact` (
    `updateId` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `platform` VARCHAR(40) NOT NULL,
    `url` TEXT NOT NULL,
    `signature` TEXT NULL,

    PRIMARY KEY (`updateId`, `kind`, `platform`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxEvent` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(6) NOT NULL,
    `type` VARCHAR(16) NOT NULL,
    `text` VARCHAR(500) NULL,
    `actionId` VARCHAR(40) NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `delivered` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `dispatchedAt` DATETIME(3) NULL,

    INDEX `InboxEvent_code_createdAt_idx`(`code`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Feedback` (
    `id` VARCHAR(191) NOT NULL,
    `text` TEXT NOT NULL,
    `source` VARCHAR(16) NOT NULL,
    `mailStatus` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `mailedAt` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ContentAction` ADD CONSTRAINT `ContentAction_stage_characterId_fkey` FOREIGN KEY (`stage`, `characterId`) REFERENCES `ContentCharacter`(`stage`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `DesktopUpdateArtifact` ADD CONSTRAINT `DesktopUpdateArtifact_updateId_fkey` FOREIGN KEY (`updateId`) REFERENCES `DesktopUpdate`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
