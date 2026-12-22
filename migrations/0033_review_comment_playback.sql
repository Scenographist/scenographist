-- #138: cue anchors use the comment's existing take_id and optional stop_id.
-- Historical comments leave the playback columns null.
ALTER TABLE review_comments ADD COLUMN cue_id TEXT;
ALTER TABLE review_comments ADD COLUMN cue_tick INTEGER;
ALTER TABLE review_comments ADD COLUMN cue_scene_revision INTEGER;
ALTER TABLE review_comments ADD COLUMN cue_rate_num INTEGER;
ALTER TABLE review_comments ADD COLUMN cue_rate_den INTEGER;
