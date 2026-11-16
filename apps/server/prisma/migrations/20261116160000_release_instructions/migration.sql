ALTER TABLE `DesktopRelease`
  ADD COLUMN `instructions` TEXT NOT NULL DEFAULT ('') COMMENT '该版本及平台的安装说明，空值使用默认步骤';

UPDATE `DesktopRelease` r JOIN `SiteSettings` s ON s.`id` = 1
SET r.`instructions` = s.`instructions`;

ALTER TABLE `DesktopUpdateArtifact`
  ADD COLUMN `version` VARCHAR(30) NULL COMMENT '该平台当前发布版本',
  ADD COLUMN `title` VARCHAR(120) NULL COMMENT '发布时的更新标题快照',
  ADD COLUMN `notes` TEXT NULL COMMENT '发布时的更新备注快照',
  ADD COLUMN `instructions` TEXT NULL COMMENT '发布时的安装说明快照',
  ADD COLUMN `publishedAt` DATETIME(3) NULL COMMENT '该平台最近发布时间';

-- Preserve published copy rather than importing potentially edited release drafts.
UPDATE `DesktopUpdateArtifact` a
JOIN `DesktopUpdate` u ON u.`id` = a.`updateId`
JOIN `SiteSettings` s ON s.`id` = 1
SET a.`version` = u.`version`, a.`title` = COALESCE(u.`title`, ''),
    a.`notes` = u.`notes`, a.`instructions` = s.`instructions`, a.`publishedAt` = u.`publishedAt`
WHERE a.`kind` = 'update';
