-- Migration 040: Climate attributes on OWB data releases
--
-- The contract milestones deliver "terrain and climate attributes" per block.
-- Terrain, soils and bedrock were already copied into contract_release_blocks;
-- this adds climate, filled when a release is built (contractReleases.js
-- addReleaseClimate) from the block's vineyard PRISM 800 m monthly series in
-- climate_monthly (entity_type 'vineyard'), 1991–2020 normal:
--
--   gdd_normal_f            growing degree days, °F base 50, April–October
--   winkler_region          Winkler region for that GDD (Jones et al. 2010 classes)
--   gs_temp_normal_f        mean temperature, April–October, °F
--   gs_precip_normal_in     precipitation, April–October, inches
--   annual_precip_normal_in precipitation, full year, inches
--
-- PRISM cells are 800 m, coarser than most blocks, so every block takes its
-- vineyard's values.
--
-- Rollback:
--   ALTER TABLE contract_release_blocks DROP COLUMN gdd_normal_f, DROP COLUMN winkler_region,
--     DROP COLUMN gs_temp_normal_f, DROP COLUMN gs_precip_normal_in, DROP COLUMN annual_precip_normal_in;

BEGIN;

ALTER TABLE contract_release_blocks
    ADD COLUMN IF NOT EXISTS gdd_normal_f            INTEGER,
    ADD COLUMN IF NOT EXISTS winkler_region          VARCHAR(12),
    ADD COLUMN IF NOT EXISTS gs_temp_normal_f        REAL,
    ADD COLUMN IF NOT EXISTS gs_precip_normal_in     REAL,
    ADD COLUMN IF NOT EXISTS annual_precip_normal_in REAL;

COMMIT;
