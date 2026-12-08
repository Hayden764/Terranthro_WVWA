-- Migration 039: How a vineyard relates to its organization
--
-- vineyards.vineyard_org (free text) names the owner or parent company, which
-- can differ from the winery in winery_id (e.g. Abbott Claim → Beck Family
-- Estates). org_relationship says what that link is:
--   estate          the winery owns and farms it (winery estate)
--   independent     an independent grower
--   parent_company  owned through a larger company
--   leased          leased or farmed by a winery that doesn't own it
--   other
-- Filled by the staging loader (load-staging-vineyards.py); NULL = not recorded.
-- Existing rows are left NULL (54 have vineyard_org = 'Independent', which can
-- be converted separately once checked).

BEGIN;

ALTER TABLE vineyards ADD COLUMN IF NOT EXISTS org_relationship VARCHAR(20);
ALTER TABLE vineyards DROP CONSTRAINT IF EXISTS vineyards_org_relationship_check;
ALTER TABLE vineyards ADD CONSTRAINT vineyards_org_relationship_check
  CHECK (org_relationship IN ('estate', 'independent', 'parent_company', 'leased', 'other'));

COMMENT ON COLUMN vineyards.org_relationship IS
  'How the vineyard relates to its org: estate, independent, parent_company, leased, other. NULL = not recorded.';

COMMIT;
