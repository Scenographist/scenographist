-- 1 when the link was made by a version whose review page shows the designer's
-- stop notes and cue names. Links made before, or by the previous Worker, stay 0
-- and keep hiding them.
ALTER TABLE review_links ADD COLUMN full_captions INTEGER NOT NULL DEFAULT 0;
