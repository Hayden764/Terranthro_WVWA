-- Migration 038: Block-to-parcel links, and a record of staging loads
--
-- 1. parcel_releases + block_parcels
--    Which county tax parcels each block sits on, worked out from geometry.
--    One row per block per parcel per parcel release. Only parcel ids are
--    stored: no owner names and no parcel shapes (migration 018 left ownership
--    to the county parcel layer in QGIS). A parcel release is one dated copy of
--    the parcel data, so links can be recomputed when parcels change without
--    losing the old ones.
--      parcel_key   the release's own unique id (ReportAll lrid)
--      parcel_id    the county's parcel / tax lot number
--      block_pct    share of the block's area on that parcel (0–1)
--    Filled by data-pipeline/scripts/compute-block-parcels.py and by the
--    staging loader. Rows go when their block is deleted.
--
-- 2. staging_loads + staging_load_map
--    Every load from the QGIS staging file is recorded, with each staging
--    site, block and org mapped to the database row it became, so a load can
--    be checked, traced back to the staging file, or undone.
--
-- 3. vineyard_blocks.name_source: allow the sources used while naming in the
--    staging file (historical maps, Google, TTB permits, own knowledge, other)
--    as well as the original four.

BEGIN;

CREATE TABLE IF NOT EXISTS parcel_releases (
    id           SERIAL PRIMARY KEY,
    name         VARCHAR(60) NOT NULL UNIQUE,      -- e.g. 'reportall-2026-05'
    provider     TEXT,
    data_through DATE,                             -- newest county update in the release
    notes        TEXT,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS block_parcels (
    block_id     INTEGER NOT NULL REFERENCES vineyard_blocks(id) ON DELETE CASCADE,
    release_id   INTEGER NOT NULL REFERENCES parcel_releases(id) ON DELETE CASCADE,
    parcel_key   VARCHAR(40) NOT NULL,
    parcel_id    VARCHAR(60),
    county_fips  CHAR(5),
    county_name  VARCHAR(40),
    overlap_m2   NUMERIC(12, 1) NOT NULL,
    block_pct    NUMERIC(5, 4) NOT NULL CHECK (block_pct > 0 AND block_pct <= 1.0001),
    computed_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (block_id, release_id, parcel_key)
);
CREATE INDEX IF NOT EXISTS idx_block_parcels_parcel_key ON block_parcels(parcel_key);
CREATE INDEX IF NOT EXISTS idx_block_parcels_parcel_id  ON block_parcels(county_fips, parcel_id);

COMMENT ON TABLE block_parcels IS
  'Tax parcels under each block, from geometry. Ids only: owner names stay in the county parcel layer (migration 018).';

CREATE TABLE IF NOT EXISTS staging_loads (
    id             SERIAL PRIMARY KEY,
    load_tag       VARCHAR(60) NOT NULL UNIQUE,
    source_dataset VARCHAR(30) NOT NULL,           -- written on the loaded vineyards and blocks
    staging_file   TEXT NOT NULL,
    summary        JSONB,
    loaded_at      TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staging_load_map (
    load_id      INTEGER NOT NULL REFERENCES staging_loads(id) ON DELETE CASCADE,
    kind         VARCHAR(10) NOT NULL CHECK (kind IN ('vineyard', 'block', 'org')),
    staging_key  TEXT NOT NULL,      -- staging vineyard_id, staging_blocks fid, or org_key
    db_id        INTEGER NOT NULL,   -- vineyards.id, vineyard_blocks.id or wineries.id
    action       VARCHAR(10) NOT NULL CHECK (action IN ('created', 'attached', 'matched')),
    PRIMARY KEY (load_id, kind, staging_key)
);
CREATE INDEX IF NOT EXISTS idx_staging_load_map_db ON staging_load_map(kind, db_id);

COMMENT ON TABLE staging_load_map IS
  'Staging site/block/org → database row, per load. created = new row; attached = staging site joined an existing vineyard; matched = staging org was an existing organization.';

ALTER TABLE vineyard_blocks DROP CONSTRAINT IF EXISTS vineyard_blocks_name_source_check;
ALTER TABLE vineyard_blocks ADD CONSTRAINT vineyard_blocks_name_source_check
  CHECK (name_source IN ('parcel_records', 'vineyard_website', 'owb_records', 'field_verification',
                         'historical_map', 'google_maps', 'ttb_permit', 'own_knowledge', 'other'));

COMMIT;
