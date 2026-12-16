-- Retry the APIs.guru sync after a previous parser produced an empty result.
UPDATE marketplace_api_catalog_sources
SET last_imported_at=NULL,last_import_count=0,last_error_code='RETRY_EMPTY_IMPORT',updated_at=now()
WHERE source_key='apis_guru' AND last_import_count=0;
