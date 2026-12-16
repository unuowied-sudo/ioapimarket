-- Per-listing record of source vs transformed OpenAPI, provenance, scores and review state.
-- Modernization never publishes or enables execution; Admin review of breaking/ambiguous items is required.
CREATE TABLE IF NOT EXISTS marketplace_api_modernizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES api_listings(id) ON DELETE RESTRICT,
 catalog_entry_id uuid REFERENCES marketplace_api_catalog_entries(id) ON DELETE RESTRICT,
 transform_version text NOT NULL,
 source_format text NOT NULL CHECK(source_format IN ('openapi3','swagger2')),
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
 transformed_sha256 text NOT NULL CHECK(transformed_sha256 ~ '^[0-9a-f]{64}$'),
 source_spec jsonb NOT NULL,
 transformed_spec jsonb NOT NULL,
 changes jsonb NOT NULL DEFAULT '[]'::jsonb,
 review_items jsonb NOT NULL DEFAULT '[]'::jsonb,
 limitations jsonb NOT NULL DEFAULT '[]'::jsonb,
 metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
 provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
 sdk_metadata jsonb NOT NULL DEFAULT '[]'::jsonb,
 quality_score smallint NOT NULL CHECK(quality_score BETWEEN 0 AND 100),
 security_score smallint NOT NULL CHECK(security_score BETWEEN 0 AND 100),
 efficiency_score smallint NOT NULL CHECK(efficiency_score BETWEEN 0 AND 100),
 review_required boolean NOT NULL,
 review_status text NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','approved','rejected','not_required')),
 reviewed_by uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
 review_note text,
 reviewed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((review_required=false AND review_status='not_required') OR (review_required=true AND review_status<>'not_required')),
 CHECK(review_status IN ('pending','not_required') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_api_modernizations_listing_hash_uq
 ON marketplace_api_modernizations(listing_id,source_sha256,transform_version);
CREATE INDEX IF NOT EXISTS marketplace_api_modernizations_review_idx
 ON marketplace_api_modernizations(review_status,created_at);
