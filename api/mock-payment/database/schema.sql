BEGIN;

CREATE SCHEMA IF NOT EXISTS demowallet;

CREATE TABLE IF NOT EXISTS demowallet.wallets (
    id text PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    balance integer NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 1000000000),
    legacy_token_hash text UNIQUE
);

CREATE TABLE IF NOT EXISTS demowallet.accounts (
    id text PRIMARY KEY,
    wallet_id text NOT NULL UNIQUE REFERENCES demowallet.wallets (id),
    password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS demowallet.sessions (
    token_hash text PRIMARY KEY,
    wallet_id text NOT NULL REFERENCES demowallet.wallets (id),
    expires_at bigint NOT NULL CHECK (expires_at > 0)
);

CREATE TABLE IF NOT EXISTS demowallet.payment_requests (
    code text PRIMARY KEY,
    recorded_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    merchant_id text NOT NULL REFERENCES demowallet.wallets (id),
    amount integer NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
    status text NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
    created_at timestamptz NOT NULL,
    payment_reference text,
    CHECK ((status = 'paid') = (payment_reference IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS demowallet.transactions (
    reference text PRIMARY KEY,
    recorded_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    kind text NOT NULL CHECK (kind IN ('cash_in', 'transfer', 'payment')),
    sender_id text REFERENCES demowallet.wallets (id),
    recipient_id text NOT NULL REFERENCES demowallet.wallets (id),
    amount integer NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
    request_code text UNIQUE REFERENCES demowallet.payment_requests (code),
    created_at timestamptz NOT NULL,
    UNIQUE (reference, request_code),
    CHECK ((kind = 'cash_in') = (sender_id IS NULL)),
    CHECK (sender_id IS NULL OR sender_id <> recipient_id),
    CHECK ((kind = 'payment') = (request_code IS NOT NULL))
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_constraint
        WHERE conrelid = 'demowallet.payment_requests'::regclass
          AND conname = 'payment_request_receipt'
    ) THEN
        ALTER TABLE demowallet.payment_requests ADD CONSTRAINT payment_request_receipt
            FOREIGN KEY (payment_reference, code)
            REFERENCES demowallet.transactions (reference, request_code)
            DEFERRABLE INITIALLY DEFERRED;
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS demowallet.idempotency_keys (
    id text PRIMARY KEY,
    wallet_id text GENERATED ALWAYS AS (split_part(id, ':', 1)) STORED
        REFERENCES demowallet.wallets (id),
    digest text NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Upgrade path for databases created before created_at existed (no-op on a fresh install).
ALTER TABLE demowallet.idempotency_keys ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Indexes for the per-wallet lookups the API performs (history, request list, expiry sweeps).
CREATE INDEX IF NOT EXISTS transactions_sender_idx     ON demowallet.transactions (sender_id, recorded_order DESC);
CREATE INDEX IF NOT EXISTS transactions_recipient_idx  ON demowallet.transactions (recipient_id, recorded_order DESC);
CREATE INDEX IF NOT EXISTS payment_requests_merchant_idx ON demowallet.payment_requests (merchant_id, recorded_order DESC);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx         ON demowallet.sessions (expires_at);
CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx ON demowallet.idempotency_keys (created_at);

COMMIT;
