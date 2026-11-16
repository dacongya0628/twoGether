ALTER TABLE `DownloadCounter`
  ADD COLUMN `windowsCount` INTEGER NOT NULL DEFAULT 0 COMMENT 'Windows 下载次数',
  ADD COLUMN `macosCount` INTEGER NOT NULL DEFAULT 0 COMMENT 'macOS 下载次数';

ALTER TABLE `Installation`
  ADD COLUMN `platform` VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT '安装平台：windows、macos；旧记录为unknown';
