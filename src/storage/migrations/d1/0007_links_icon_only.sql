-- アイコン記法（[name.icon]）だけによる参照なら 1（#279）。関連ページ・被リンク数・ページの links には数えず、
-- リネームでのリンク元の書き換えと hasBackLinksOrIcons にだけ使う。既存の行は 0 のままなので、
-- scripts/reindex-d1.ts で作り直すまでは、これまでどおりアイコン記法の参照もリンクとして数える。
ALTER TABLE links ADD COLUMN icon_only INTEGER NOT NULL DEFAULT 0;
