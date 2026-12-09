-- =====================================================================
-- Migration 001 - overflow-safe reference numbers + gapless official receipts
-- Apply ONCE to a database created from an older database/schema.sql:
--   psql -h 127.0.0.1 -U demowallet_app -d campact_dev -f database/migrations/001_reference_numbers_and_timezone.sql
-- Fresh installs do not need it (schema.sql already contains these changes).
-- Safe to re-run: every statement is idempotent.
-- =====================================================================
BEGIN;
SET LOCAL search_path = campact, public;

CREATE OR REPLACE FUNCTION format_ref(prefix text, n bigint, width integer) RETURNS text AS $$
    SELECT prefix || CASE WHEN length(n::text) >= width THEN n::text ELSE lpad(n::text, width, '0') END
$$ LANGUAGE sql IMMUTABLE;

CREATE TABLE IF NOT EXISTS ref_counters (
    name       text PRIMARY KEY,
    last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0)
);
CREATE OR REPLACE FUNCTION next_gapless(counter text) RETURNS bigint AS $$
    INSERT INTO ref_counters (name, last_value) VALUES (counter, 1)
    ON CONFLICT (name) DO UPDATE SET last_value = ref_counters.last_value + 1
    RETURNING last_value
$$ LANGUAGE sql VOLATILE;

-- Continue receipt numbering from the highest number already issued (keeps the old numbers valid).
INSERT INTO ref_counters (name, last_value)
SELECT 'official_receipt', COALESCE(MAX(substring(or_no FROM '([0-9]+)$')::bigint), 0)
FROM official_receipts WHERE or_no ~ '^OR-[0-9]{4}-[0-9]+$'
ON CONFLICT (name) DO UPDATE SET last_value = GREATEST(ref_counters.last_value, EXCLUDED.last_value);

ALTER TABLE document_requests ALTER COLUMN request_no SET DEFAULT format_ref('REQ-', nextval('request_no_seq'), 4);
ALTER TABLE payments          ALTER COLUMN txn_no     SET DEFAULT format_ref('TXN-', nextval('txn_no_seq'), 4);
ALTER TABLE official_receipts ALTER COLUMN or_no      SET DEFAULT
    ('OR-' || to_char(now() AT TIME ZONE 'Asia/Manila', 'YYYY') || '-' || format_ref('', next_gapless('official_receipt'), 6));

-- Numbers produced by the old defaults after a counter passed its width were wrong/truncated (e.g. REQ-1000 for
-- sequence value 10000). Rows that exist are valid and unique, so they are left untouched.
COMMIT;
