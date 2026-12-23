-- #138: a review comment can be anchored to a journey stop of the take it was
-- made on. The id is a stable stop id from the scene's saved experience plan
-- (#133); older Workers ignore the column.
ALTER TABLE review_comments ADD COLUMN stop_id TEXT;
