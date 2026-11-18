-- Desktop user presence / usage stats for admin list
ALTER TABLE `DesktopUser`
  ADD COLUMN `totalCompanionMs` BIGINT NOT NULL DEFAULT 0 COMMENT '累计陪伴时长（毫秒，由桌面端上报）',
  ADD COLUMN `usageDays` INTEGER NOT NULL DEFAULT 0 COMMENT '累计使用天数（陪伴≥1分钟的日历天，由桌面端上报）',
  ADD COLUMN `appVersion` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最近上报的桌面版本号',
  ADD COLUMN `platform` VARCHAR(16) NOT NULL DEFAULT '' COMMENT '最近上报的系统：windows / macos / unknown';
