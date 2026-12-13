-- Editable proposal (#6): rooms, placements, ambience and cue references a
-- breakdown suggests, beside the legacy rows. Nullable: every existing row
-- reads as having no proposal and behaves exactly as before.
ALTER TABLE breakdowns ADD COLUMN proposal TEXT;
