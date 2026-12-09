-- =====================================================================
-- CAMPACT database (PostgreSQL) - v2
-- Student request -> pay (DemoWallet / over the counter) -> Accounting
-- verification + official receipt -> Registrar processing -> release.
-- Admin: users & roles, view-only transactions, append-only audit log.
--
-- Payments are SIMULATED. DemoWallet replaces PayMongo. Amounts are whole
-- demo credits shown as pesos in the UI (1 credit = shown as P1).
-- Run after demowallet/database/schema.sql if you want the optional FKs.
-- =====================================================================
BEGIN;

CREATE SCHEMA IF NOT EXISTS campact;
SET LOCAL search_path = campact, public;

-- -------------------------- Types --------------------------
CREATE TYPE user_role       AS ENUM ('student', 'accounting', 'registrar', 'admin');
CREATE TYPE account_status  AS ENUM ('active', 'pending', 'deactivated');   -- User form

-- Request status (list filters + student/registrar tables in the design).
-- The 6-step tracker (Submitted, Paid, Verified, Processing, Ready, Released)
-- is derived in v_request_tracker.
CREATE TYPE request_status AS ENUM (
    'awaiting_payment', 'verifying_payment', 'processing', 'ready_for_release',
    'released', 'incomplete', 'on_hold', 'cancelled'
);
CREATE TYPE payment_method AS ENUM ('demowallet', 'over_the_counter');
-- "Payment" column: what the gateway said
CREATE TYPE gateway_status AS ENUM ('pending', 'paid', 'failed', 'reversed');
-- "Accounting" column: has a cashier confirmed it?
CREATE TYPE verification_status AS ENUM ('none', 'pending', 'verified', 'rejected');
CREATE TYPE exception_type   AS ENUM ('failed_payment', 'disputed_payment', 'incomplete_request', 'correction_requested');
CREATE TYPE exception_status AS ENUM ('open', 'resolved');
CREATE TYPE exception_action AS ENUM ('returned_to_student', 'escalated_to_accounting', 'resolved');
CREATE TYPE release_method   AS ENUM ('pickup_registrar');
CREATE TYPE integration_state AS ENUM ('connected', 'online', 'degraded', 'offline');

-- -------------------------- Reference numbers --------------------------
-- format_ref pads to a minimum width but NEVER truncates: lpad(10000::text, 4, '0') returns '1000',
-- which silently produced duplicate REQ-/TXN- numbers once a counter passed its width.
CREATE OR REPLACE FUNCTION format_ref(prefix text, n bigint, width integer) RETURNS text AS $$
    SELECT prefix || CASE WHEN length(n::text) >= width THEN n::text ELSE lpad(n::text, width, '0') END
$$ LANGUAGE sql IMMUTABLE;

-- Official receipt numbers must be gapless for audit. A sequence skips values when a transaction rolls back,
-- so receipts use a counter row that is locked and incremented inside the issuing transaction.
CREATE TABLE ref_counters (
    name       text PRIMARY KEY,
    last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0)
);
CREATE OR REPLACE FUNCTION next_gapless(counter text) RETURNS bigint AS $$
    INSERT INTO ref_counters (name, last_value) VALUES (counter, 1)
    ON CONFLICT (name) DO UPDATE SET last_value = ref_counters.last_value + 1
    RETURNING last_value
$$ LANGUAGE sql VOLATILE;

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

-- -------------------------- Accounts --------------------------
-- school_id = student number (e.g. 2025-00179-CP-0) or faculty/employee ID.
CREATE TABLE users (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    role          user_role      NOT NULL,
    school_id     text           NOT NULL UNIQUE,
    full_name     text           NOT NULL CHECK (length(full_name) BETWEEN 1 AND 120),
    email         text           UNIQUE,
    password_hash text           NOT NULL,                  -- bcrypt / argon2 only
    status        account_status NOT NULL DEFAULT 'pending',
    last_login_at timestamptz,
    created_at    timestamptz    NOT NULL DEFAULT now(),
    updated_at    timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX users_role_idx ON users (role, status);
CREATE TRIGGER users_touch BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE student_profiles (
    user_id  bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    program  text NOT NULL                                  -- e.g. BSIT
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id    bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device     text,                                        -- mobile / desktop
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE password_resets (                              -- "Forgot password"
    token_hash text PRIMARY KEY,
    user_id    bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);

-- Admin > User & Roles > "Role permissions" (checkbox grid)
CREATE TABLE role_permissions (
    role       user_role NOT NULL,
    permission text      NOT NULL CHECK (permission IN
               ('view_requests', 'process_release', 'verify_payments', 'manage_users', 'view_audit_log')),
    granted    boolean   NOT NULL DEFAULT false,
    PRIMARY KEY (role, permission)
);
-- Admin is deliberately separate from payment verification and processing.
INSERT INTO role_permissions (role, permission, granted) VALUES
    ('registrar',  'view_requests',   true),  ('registrar',  'process_release', true),
    ('registrar',  'verify_payments', false), ('registrar',  'manage_users',    false),
    ('registrar',  'view_audit_log',  false),
    ('accounting', 'view_requests',   true),  ('accounting', 'verify_payments', true),
    ('accounting', 'process_release', false), ('accounting', 'manage_users',    false),
    ('accounting', 'view_audit_log',  false),
    ('admin',      'manage_users',    true),  ('admin',      'view_audit_log',  true),
    ('admin',      'view_requests',   true),  ('admin',      'verify_payments', false),
    ('admin',      'process_release', false);

-- -------------------------- Service catalog / Fee Guide --------------------------
CREATE TABLE services (
    id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            text NOT NULL UNIQUE,
    description     text,
    fee_per_copy    integer NOT NULL DEFAULT 0 CHECK (fee_per_copy BETWEEN 0 AND 1000000), -- 0 = "No fee"
    processing_days smallint CHECK (processing_days >= 0),  -- "Processing time: [DAYS]"
    is_active       boolean NOT NULL DEFAULT true,
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER services_touch BEFORE UPDATE ON services
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Taken from the "Fee Guide" screen. Processing days left NULL: not in the design.
INSERT INTO services (name, fee_per_copy) VALUES
    ('Transcript of Records - Second and Succeeding Copies', 350),
    ('Transcript of Records - Copy for Another School', 400),
    ('Certificate of Enrollment', 150),
    ('Good Moral Certificate', 150),
    ('Certificate of Registration', 150),
    ('Diploma Certified Copy', 150);

CREATE TABLE ticket_categories (                            -- "Ticket Category" dropdown
    id   smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE
);
INSERT INTO ticket_categories (name) VALUES ('Concern');

-- -------------------------- Requests --------------------------
CREATE SEQUENCE request_no_seq;

CREATE TABLE document_requests (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_no         text NOT NULL UNIQUE
                       DEFAULT format_ref('REQ-', nextval('request_no_seq'), 4),
    student_id         bigint   NOT NULL REFERENCES users (id),
    service_id         integer  NOT NULL REFERENCES services (id),
    ticket_category_id smallint REFERENCES ticket_categories (id),
    program            text     NOT NULL,                   -- snapshot at time of request
    copies             smallint NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 20),
    description        text,                                -- "Description" / purpose
    fee_per_copy       integer  NOT NULL CHECK (fee_per_copy >= 0),   -- frozen at submit
    total_amount       integer  NOT NULL CHECK (total_amount BETWEEN 0 AND 1000000),
    status             request_status NOT NULL DEFAULT 'awaiting_payment',
    registrar_notes    text,                                -- "Registrar notes"
    hold_reason        text,                                -- required by app when on_hold
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CHECK (total_amount = fee_per_copy * copies),
    CHECK (status <> 'on_hold' OR hold_reason IS NOT NULL)
);
CREATE INDEX requests_student_idx ON document_requests (student_id, created_at DESC);
CREATE INDEX requests_status_idx  ON document_requests (status);
CREATE TRIGGER document_requests_touch BEFORE UPDATE ON document_requests
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- "Status history" panel: time / by / change. changed_by NULL = system/gateway.
CREATE TABLE request_status_history (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id bigint NOT NULL REFERENCES document_requests (id) ON DELETE CASCADE,
    old_status request_status,
    new_status request_status NOT NULL,
    changed_by bigint REFERENCES users (id),
    source     text NOT NULL DEFAULT 'app',                 -- 'app' or 'DemoWallet'
    note       text,
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX status_history_idx ON request_status_history (request_id, changed_at);

-- -------------------------- Payments --------------------------
CREATE SEQUENCE txn_no_seq;

CREATE TABLE payments (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    txn_no        text NOT NULL UNIQUE
                  DEFAULT format_ref('TXN-', nextval('txn_no_seq'), 4),
    request_id    bigint NOT NULL REFERENCES document_requests (id),
    method        payment_method NOT NULL,
    amount        integer NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
    gateway       gateway_status NOT NULL DEFAULT 'pending',
    verification  verification_status NOT NULL DEFAULT 'none',
    -- DemoWallet link (demowallet.payment_requests.code / transactions.reference)
    demowallet_request_code text UNIQUE CHECK (demowallet_request_code ~ '^qr_[a-f0-9]{24}$'),
    demowallet_reference    text UNIQUE CHECK (demowallet_reference ~ '^sim_[a-f0-9]{24}$'),
    counter_ref   text,                                     -- cashier slip no. for over_the_counter
    paid_at       timestamptz,
    verified_by   bigint REFERENCES users (id),             -- Accounting
    verified_at   timestamptz,
    note_to_student text,                                   -- optional note
    reject_remarks text,                                    -- required to reject / mark failed
    reversed_by   bigint REFERENCES users (id),
    reversed_at   timestamptz,
    reverse_reason text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (method <> 'demowallet' OR demowallet_request_code IS NOT NULL),
    CHECK (gateway <> 'paid' OR paid_at IS NOT NULL),
    CHECK (method <> 'demowallet' OR gateway NOT IN ('paid','reversed') OR demowallet_reference IS NOT NULL),
    CHECK (verification <> 'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
    CHECK (verification <> 'verified' OR gateway = 'paid'),
    CHECK (verification <> 'rejected' OR reject_remarks IS NOT NULL),
    CHECK (gateway <> 'reversed' OR (reversed_by IS NOT NULL AND reverse_reason IS NOT NULL))
);
CREATE INDEX payments_request_idx ON payments (request_id);
CREATE INDEX payments_queue_idx   ON payments (gateway, verification);
-- Only one live attempt per request (failed / reversed / rejected ones don't count)
CREATE UNIQUE INDEX payments_one_live_per_request ON payments (request_id)
    WHERE gateway IN ('pending', 'paid') AND verification <> 'rejected';
CREATE TRIGGER payments_touch BEFORE UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Raw gateway events (payment.paid, payment.failed ...).
-- "A gateway event is not yet verified payment. Accounting must verify it first."
CREATE TABLE payment_events (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id  bigint NOT NULL REFERENCES payments (id),
    event_id    text   NOT NULL UNIQUE,                     -- idempotent: ignore replays
    event_type  text   NOT NULL CHECK (event_type IN ('payment.paid', 'payment.failed')),
    payload     jsonb  NOT NULL DEFAULT '{}',
    received_at timestamptz NOT NULL DEFAULT now()
);

-- OR-<year>-<6+ digits>. The year follows campus time (Asia/Manila), not the database server's time zone.
CREATE TABLE official_receipts (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id bigint NOT NULL UNIQUE REFERENCES payments (id),
    or_no      text NOT NULL UNIQUE
               DEFAULT ('OR-' || to_char(now() AT TIME ZONE 'Asia/Manila', 'YYYY') || '-' || format_ref('', next_gapless('official_receipt'), 6)),
    issued_by  bigint NOT NULL REFERENCES users (id),
    issued_at  timestamptz NOT NULL DEFAULT now()
);

-- -------------------------- Registrar: processing, release, exceptions --------------------------
CREATE TABLE processing_steps (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id   bigint NOT NULL REFERENCES document_requests (id) ON DELETE CASCADE,
    step_order   smallint NOT NULL,
    label        text NOT NULL,
    completed_by bigint REFERENCES users (id),
    completed_at timestamptz,
    UNIQUE (request_id, step_order)
);

CREATE TABLE releases (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id  bigint NOT NULL UNIQUE REFERENCES document_requests (id),
    released_by bigint NOT NULL REFERENCES users (id),
    method      release_method NOT NULL DEFAULT 'pickup_registrar',
    received_by text NOT NULL,                              -- "Full name and ID presented"
    released_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE exceptions (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id  bigint NOT NULL REFERENCES document_requests (id),
    payment_id  bigint REFERENCES payments (id),
    type        exception_type   NOT NULL,
    status      exception_status NOT NULL DEFAULT 'open',
    action      exception_action,
    reason      text,                                       -- required when an action is taken
    opened_by   bigint REFERENCES users (id),
    resolved_by bigint REFERENCES users (id),
    opened_at   timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    CHECK (action IS NULL OR reason IS NOT NULL),
    CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
    CHECK (type NOT IN ('failed_payment','disputed_payment') OR payment_id IS NOT NULL)
);
CREATE INDEX exceptions_open_idx ON exceptions (status, opened_at);

-- -------------------------- Announcements / notifications --------------------------
CREATE TABLE announcements (                                -- "Registrar window hours..."
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title      text NOT NULL,
    body       text NOT NULL,
    audience   user_role,                                   -- NULL = everyone
    posted_by  bigint NOT NULL REFERENCES users (id),
    is_active  boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    request_id bigint REFERENCES document_requests (id) ON DELETE CASCADE,
    message    text NOT NULL,
    read_at    timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, read_at);

-- -------------------------- Admin: audit log (never deleted) + integration status --------------------------
CREATE TABLE audit_logs (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    user_id     bigint REFERENCES users (id),               -- NULL = system
    actor       text NOT NULL,                              -- name shown in log, e.g. 'DemoWallet'
    role        text NOT NULL,                              -- user role or 'System'
    action      text NOT NULL CHECK (action IN
                ('approved_request', 'verified_payment', 'reversed_payment',
                 'changed_permissions', 'released_document', 'payment_received',
                 'rejected_payment', 'user_saved', 'other')),
    record      text,                                       -- REQ-0071 / TXN-0002 / 'Role: Registrar'
    change_from text,
    change_to   text,
    reason      text,
    flagged     boolean NOT NULL DEFAULT false,
    CHECK (action <> 'reversed_payment' OR reason IS NOT NULL)
);
CREATE INDEX audit_time_idx    ON audit_logs (occurred_at DESC);
CREATE INDEX audit_flagged_idx ON audit_logs (flagged) WHERE flagged;

CREATE OR REPLACE FUNCTION block_audit_changes() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION block_audit_changes();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION block_audit_changes();

CREATE TABLE integration_status (                           -- Admin dashboard panel
    name          text PRIMARY KEY,                         -- 'demowallet_webhook', 'internal_api'
    state         integration_state NOT NULL,
    failed_events integer NOT NULL DEFAULT 0,
    checked_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO integration_status (name, state) VALUES
    ('demowallet_webhook', 'connected'), ('internal_api', 'online');

-- -------------------------- Business rules in the database --------------------------
-- 1. Status history is written automatically.
CREATE OR REPLACE FUNCTION log_request_status() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO request_status_history (request_id, old_status, new_status, changed_by)
        VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
                NULLIF(current_setting('campact.user_id', true), '')::bigint);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER document_requests_history AFTER INSERT OR UPDATE ON document_requests
    FOR EACH ROW EXECUTE FUNCTION log_request_status();
-- App: SET LOCAL campact.user_id = '<id>'; in each transaction.

-- 2. "Processing and release stay locked until payment is verified."
--    Free services (fee 0) skip payment.
CREATE OR REPLACE FUNCTION enforce_payment_lock() RETURNS trigger AS $$
BEGIN
    IF NEW.status IN ('processing', 'ready_for_release', 'released')
       AND NEW.total_amount > 0
       AND NOT EXISTS (SELECT 1 FROM payments p
                       WHERE p.request_id = NEW.id
                         AND p.gateway = 'paid' AND p.verification = 'verified') THEN
        RAISE EXCEPTION 'Request % is locked: payment not verified by Accounting', NEW.request_no;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER document_requests_lock BEFORE INSERT OR UPDATE OF status ON document_requests
    FOR EACH ROW EXECUTE FUNCTION enforce_payment_lock();

-- 3. Processing checklist is created when processing starts.
CREATE OR REPLACE FUNCTION seed_processing_steps() RETURNS trigger AS $$
BEGIN
    IF NEW.status = 'processing' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'processing') THEN
        INSERT INTO processing_steps (request_id, step_order, label) VALUES
            (NEW.id, 1, 'Records verified'),
            (NEW.id, 2, 'Clearance confirmed'),
            (NEW.id, 3, 'Document printed and signed')
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER document_requests_steps AFTER INSERT OR UPDATE OF status ON document_requests
    FOR EACH ROW EXECUTE FUNCTION seed_processing_steps();

-- 4. "Mark ready for release" needs every checklist item done.
CREATE OR REPLACE FUNCTION enforce_checklist() RETURNS trigger AS $$
BEGIN
    IF NEW.status = 'ready_for_release' AND OLD.status IS DISTINCT FROM 'ready_for_release'
       AND EXISTS (SELECT 1 FROM processing_steps WHERE request_id = NEW.id AND completed_at IS NULL) THEN
        RAISE EXCEPTION 'Complete the processing checklist for % first', NEW.request_no;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER document_requests_checklist BEFORE UPDATE OF status ON document_requests
    FOR EACH ROW EXECUTE FUNCTION enforce_checklist();

-- -------------------------- Views for each dashboard --------------------------
CREATE VIEW v_student_dashboard AS
SELECT student_id,
       count(*) FILTER (WHERE created_at >= now() - interval '7 days')                    AS new_requests,
       count(*) FILTER (WHERE status NOT IN ('released', 'cancelled'))                    AS active_requests,
       count(*) FILTER (WHERE status = 'awaiting_payment')                                AS awaiting_payment,
       count(*) FILTER (WHERE status = 'ready_for_release')                               AS ready_for_pickup
FROM document_requests GROUP BY student_id;

CREATE VIEW v_accounting_dashboard AS
SELECT count(*) FILTER (WHERE gateway = 'paid' AND verification = 'verified' AND verified_at::date = current_date) AS paid_today,
       count(*) FILTER (WHERE gateway = 'paid' AND verification IN ('none', 'pending'))   AS pending,
       count(*) FILTER (WHERE gateway = 'failed' OR verification = 'rejected')            AS failed,
       coalesce(sum(amount) FILTER (WHERE gateway = 'paid' AND verification = 'verified'), 0) AS total_amount
FROM payments;

CREATE VIEW v_registrar_dashboard AS
SELECT count(*) FILTER (WHERE created_at >= now() - interval '7 days')  AS new_requests,
       count(*) FILTER (WHERE status = 'verifying_payment')             AS awaiting_payment_verification,
       count(*) FILTER (WHERE status = 'processing')                    AS in_processing,
       count(*) FILTER (WHERE status = 'ready_for_release')             AS ready_for_release
FROM document_requests;

CREATE VIEW v_admin_dashboard AS
SELECT (SELECT count(*) FROM users WHERE status = 'active')                              AS active_users,
       (SELECT count(*) FROM document_requests WHERE created_at >= date_trunc('month', now())) AS requests_this_month,
       (SELECT count(*) FROM payments WHERE gateway = 'paid')                            AS payments_recorded,
       (SELECT count(*) FROM audit_logs WHERE flagged)                                   AS flagged_events;

-- 6-step tracker: Submitted, Paid, Verified, Processing, Ready, Released
CREATE VIEW v_request_tracker AS
SELECT r.id AS request_id, r.request_no, r.status,
       true AS submitted,
       (r.total_amount = 0 OR EXISTS (SELECT 1 FROM payments p WHERE p.request_id = r.id AND p.gateway = 'paid')) AS paid,
       (r.total_amount = 0 OR EXISTS (SELECT 1 FROM payments p WHERE p.request_id = r.id AND p.verification = 'verified')) AS verified,
       r.status IN ('processing', 'ready_for_release', 'released') AS processing,
       r.status IN ('ready_for_release', 'released') AS ready,
       r.status = 'released' AS released
FROM document_requests r;

-- Admin "Transaction Monitoring" table (view-only)
CREATE VIEW v_transaction_monitor AS
SELECT p.txn_no, r.request_no, p.amount, p.demowallet_reference,
       p.gateway AS payment, p.verification AS accounting, r.status AS registrar, p.updated_at
FROM payments p JOIN document_requests r ON r.id = p.request_id;

COMMIT;

-- Optional hard links to DemoWallet (same database only):
-- ALTER TABLE campact.payments
--   ADD FOREIGN KEY (demowallet_request_code) REFERENCES demowallet.payment_requests (code),
--   ADD FOREIGN KEY (demowallet_reference)    REFERENCES demowallet.transactions (reference);
