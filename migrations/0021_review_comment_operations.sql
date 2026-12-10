-- #138: a reviewer's Retry after a lost acknowledgement must not store a second
-- comment. The page sends an Idempotency-Key header per submission; the Worker
-- keeps it on the row and answers a repeat with the stored comment. Rows made
-- without a key stay NULL and are not constrained. Older Workers ignore the
-- column and the header, so rolling the Worker back restores today's behaviour.
ALTER TABLE review_comments ADD COLUMN operation_id TEXT;
CREATE UNIQUE INDEX idx_review_comments_operation
  ON review_comments (link_id, operation_id) WHERE operation_id IS NOT NULL;
