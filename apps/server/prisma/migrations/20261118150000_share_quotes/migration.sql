ALTER TABLE `SiteSettings`
  ADD COLUMN `shareQuotes` JSON NULL COMMENT '公用分享语录草稿',
  ADD COLUMN `publishedShareQuotes` JSON NULL COMMENT '已发布公用分享语录';

ALTER TABLE `ContentCharacter`
  ADD COLUMN `shareQuotes` JSON NULL COMMENT '角色专属分享语录，空时使用公用语录';
