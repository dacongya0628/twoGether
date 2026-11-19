-- Single administrator note on each desktop user (empty = cleared).
ALTER TABLE `DesktopUser`
  ADD COLUMN `adminNote` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '管理员备注（仅管理端，清空即删除）';
