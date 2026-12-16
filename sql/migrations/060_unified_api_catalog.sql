-- Unified external API catalogue. Discovery does not grant execution, ownership, or resale rights.
CREATE TABLE IF NOT EXISTS marketplace_api_catalog_sources (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source_key text NOT NULL UNIQUE,
 display_name text NOT NULL,
 source_url text NOT NULL,
 enabled boolean NOT NULL DEFAULT true,
 last_imported_at timestamptz,
 last_import_count integer NOT NULL DEFAULT 0 CHECK(last_import_count>=0),
 last_error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS marketplace_api_catalog_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source_id uuid NOT NULL REFERENCES marketplace_api_catalog_sources(id) ON DELETE RESTRICT,
 source_item_key text NOT NULL,
 provider_name text,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 200),
 description text NOT NULL DEFAULT '',
 category text NOT NULL DEFAULT 'General',
 api_version text,
 spec_format text NOT NULL DEFAULT 'openapi' CHECK(spec_format IN ('openapi','swagger','postman','graphql','asyncapi','protobuf','other')),
 spec_url text NOT NULL,
 documentation_url text,
 source_url text,
 logo_url text,
 license_name text,
 license_url text,
 terms_url text,
 spec_sha256 text,
 status text NOT NULL DEFAULT 'discovered'
  CHECK(status IN ('discovered','claim_pending','claimed','imported','duplicate','rejected','unsupported','suspended')),
 raw_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 linked_listing_id uuid REFERENCES api_listings(id) ON DELETE RESTRICT,
 first_seen_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_id,source_item_key)
);
CREATE INDEX IF NOT EXISTS marketplace_api_catalog_entries_search_idx
 ON marketplace_api_catalog_entries(status,lower(category),lower(name));
CREATE INDEX IF NOT EXISTS marketplace_api_catalog_entries_provider_idx
 ON marketplace_api_catalog_entries(provider_name,api_version);
CREATE INDEX IF NOT EXISTS marketplace_api_catalog_entries_listing_idx
 ON marketplace_api_catalog_entries(linked_listing_id) WHERE linked_listing_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS marketplace_api_catalog_claims (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 catalog_entry_id uuid NOT NULL REFERENCES marketplace_api_catalog_entries(id) ON DELETE RESTRICT,
 developer_id uuid NOT NULL REFERENCES developer_profiles(id) ON DELETE RESTRICT,
 claimant_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
 evidence_url text NOT NULL,
 attestation text NOT NULL CHECK(length(trim(attestation)) BETWEEN 30 AND 2000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','withdrawn')),
 reviewed_by uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
 review_note text,
 created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_api_catalog_claim_pending_uq
 ON marketplace_api_catalog_claims(catalog_entry_id,developer_id) WHERE status='pending';

INSERT INTO marketplace_api_catalog_sources(source_key,display_name,source_url)
VALUES('apis_guru','APIs.guru OpenAPI Directory','https://api.apis.guru/v2/list.json')
ON CONFLICT(source_key) DO UPDATE SET display_name=EXCLUDED.display_name,source_url=EXCLUDED.source_url,updated_at=now();

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_api_catalog_one_approved_claim_uq
 ON marketplace_api_catalog_claims(catalog_entry_id) WHERE status='approved';
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_api_catalog_one_listing_uq
 ON marketplace_api_catalog_entries(linked_listing_id) WHERE linked_listing_id IS NOT NULL;

INSERT INTO marketplace_api_catalog_sources(source_key,display_name,source_url)
VALUES('openapi_catalog','OpenAPI Catalog','https://openapicatalog.com/llms-full.txt')
ON CONFLICT(source_key) DO UPDATE SET display_name=EXCLUDED.display_name,source_url=EXCLUDED.source_url,updated_at=now();
