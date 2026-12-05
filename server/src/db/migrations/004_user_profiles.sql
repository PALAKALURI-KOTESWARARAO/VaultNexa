-- User profile avatar storage (safe raster types only, no SVG)

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_data BYTEA,
  ADD COLUMN IF NOT EXISTS avatar_mime TEXT;
