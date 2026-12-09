-- ============================================================================
-- CAMPACT SQL QUERIES
-- Database: PostgreSQL
-- Schema: campact
--
-- PURPOSE:
-- Reference queries for creating requests, retrieving records, joining tables,
-- updating request status, filtering, sorting, grouping, and dashboard reports.
--
-- EXECUTION NOTES:
-- 1. Run the official CAMPACT schema.sql first.
-- 2. Run seed.sql after schema.sql. (seed.sql adds the demo-only free
--    CAV/APOSTILLE service used by query 4B.)
-- 3. Execute one section at a time in pgAdmin Query Tool.
-- 4. This file contains SQL only. Explanations and instructions are comments.
-- 5. INSERT and UPDATE statements change data. Read their comments before
--    executing them, and use a development database for testing.
-- ============================================================================

SET search_path TO campact, public;


-- ============================================================================
-- 1. INSERT
-- Create a new document request for a student.
--
-- BEFORE EXECUTION:
-- - Confirm that the student exists and has a student_profiles record.
-- - Confirm that the selected service and ticket category exist.
-- - Change the school_id or service name when needed.
-- - Each execution creates another request; do not repeat unless intended.
--
-- This query calculates the total from the current service fee and inserts
-- the request with the initial status 'awaiting_payment'.
-- ============================================================================

INSERT INTO document_requests (
    student_id, service_id, ticket_category_id, program, copies,
    description, fee_per_copy, total_amount, status
)
SELECT
    u.id, s.id, tc.id, sp.program, 1,
    'For school requirements', s.fee_per_copy, s.fee_per_copy,
    'awaiting_payment'
FROM users AS u
JOIN student_profiles AS sp ON sp.user_id = u.id
JOIN services AS s
    ON s.name = 'Transcript of Records - Second and Succeeding Copies'
   AND s.is_active = true
JOIN ticket_categories AS tc ON tc.name = 'Concern'
WHERE u.school_id = 'DEMO-STUD-001'
  AND u.role = 'student'
RETURNING *;


-- ============================================================================
-- 2. SELECT
-- Retrieve user, document request, and service records.
-- SELECT does not modify database records.
-- ============================================================================

-- 2A. Retrieve user information.
SELECT id, school_id, full_name, email, role, status
FROM users
ORDER BY id;

-- 2B. Retrieve document request records.
SELECT id, request_no, student_id, service_id, program, copies,
       total_amount, status, created_at
FROM document_requests
ORDER BY created_at DESC;

-- 2C. Retrieve available document services.
SELECT id, name, description, fee_per_copy, processing_days, is_active
FROM services
ORDER BY name;


-- ============================================================================
-- 3. JOIN
-- Display student, request, service, and payment information together.
--
-- LEFT JOIN keeps requests in the result even when they do not have a payment.
-- A request can have multiple payment attempts over time, so it may appear
-- more than once in this result. This is expected.
-- ============================================================================

SELECT
    u.full_name,
    u.school_id,
    r.request_no,
    s.name AS document_type,
    r.copies,
    r.total_amount,
    r.status AS request_status,
    p.txn_no,
    p.gateway AS payment_status,
    p.verification AS accounting_verification
FROM document_requests AS r
JOIN users AS u ON u.id = r.student_id
JOIN services AS s ON s.id = r.service_id
LEFT JOIN payments AS p ON p.request_id = r.id
ORDER BY r.created_at DESC, p.created_at DESC;


-- ============================================================================
-- 4. UPDATE
-- Move an eligible document request to 'processing'.
--
-- FIRST: Run query 4A to find an eligible request.
-- Eligible means the request is 'awaiting_payment' and is either free
-- or has a payment that is both paid and verified.
--
-- NOTE ABOUT THE PROVIDED SEED DATA:
-- The seeded requests may not include an eligible request. Request 1 is
-- unpaid, while the other seeded requests have already moved to later statuses.
-- If query 4A returns no rows, run the OPTIONAL TEST INSERT in 4B below.
--
-- The database trigger also enforces the payment rule.
-- ============================================================================

-- 4A. Find existing requests eligible to move to processing.
SELECT
    r.request_no,
    r.total_amount,
    r.status,
    CASE
        WHEN r.total_amount = 0 THEN 'No payment required'
        WHEN EXISTS (
            SELECT 1
            FROM payments AS p
            WHERE p.request_id = r.id
              AND p.gateway = 'paid'
              AND p.verification = 'verified'
        ) THEN 'Payment verified'
        ELSE 'Payment not yet verified'
    END AS payment_check
FROM document_requests AS r
WHERE r.status = 'awaiting_payment'
  AND (
      r.total_amount = 0
      OR EXISTS (
          SELECT 1
          FROM payments AS p
          WHERE p.request_id = r.id
            AND p.gateway = 'paid'
            AND p.verification = 'verified'
      )
  )
ORDER BY r.created_at;


-- 4B. OPTIONAL TEST INSERT: Create a free CAV request for the demo student.
-- Run this only if query 4A returns no eligible rows.
-- It creates a new request. Copy the returned request_no for query 4C.
INSERT INTO document_requests (
    student_id,
    service_id,
    ticket_category_id,
    program,
    copies,
    description,
    fee_per_copy,
    total_amount,
    status
)
SELECT
    u.id,
    s.id,
    tc.id,
    sp.program,
    1,
    'DBA testing: free CAV document request',
    s.fee_per_copy,
    s.fee_per_copy,
    'awaiting_payment'
FROM users AS u
JOIN student_profiles AS sp ON sp.user_id = u.id
JOIN services AS s
    ON s.name = 'Credentials Service (Certification, Authentication, Verification) CAV/APOSTILLE'
   AND s.is_active = true
JOIN ticket_categories AS tc ON tc.name = 'Concern'
WHERE u.school_id = 'DEMO-STUD-001'
  AND u.role = 'student'
  AND s.fee_per_copy = 0
RETURNING request_no, id, total_amount, status;

-- 4C. Update one eligible request.
-- Replace the placeholder with the request_no returned by query 4A or 4B.
-- Do not run this until you have copied a real request_no.
UPDATE document_requests
SET status = 'processing'
WHERE request_no = 'REPLACE-WITH-ELIGIBLE-REQUEST-NO'
  AND status = 'awaiting_payment'
  AND (
      total_amount = 0
      OR EXISTS (
          SELECT 1
          FROM payments AS p
          WHERE p.request_id = document_requests.id
            AND p.gateway = 'paid'
            AND p.verification = 'verified'
      )
  )
RETURNING *;


-- ============================================================================
-- 5. WHERE
-- Filter records using specific conditions.
-- ============================================================================

-- 5A. Requests waiting for payment.
SELECT request_no, student_id, total_amount, status, created_at
FROM document_requests
WHERE status = 'awaiting_payment';

-- 5B. Requests belonging to a specific student.
-- Uses school_id instead of assuming a numeric user ID.
SELECT
    r.request_no,
    r.total_amount,
    r.status,
    r.created_at
FROM document_requests AS r
JOIN users AS u ON u.id = r.student_id
WHERE u.school_id = 'DEMO-STUD-001'
  AND u.role = 'student'
ORDER BY r.created_at DESC;

-- 5C. Requests with a fee greater than zero.
SELECT request_no, total_amount, status
FROM document_requests
WHERE total_amount > 0;


-- ============================================================================
-- 6. ORDER BY
-- Sort query results.
-- ============================================================================

-- 6A. Show the newest document requests first.
SELECT request_no, student_id, total_amount, status, created_at
FROM document_requests
ORDER BY created_at DESC;

-- 6B. Show services from the lowest fee to the highest fee.
SELECT name, fee_per_copy
FROM services
ORDER BY fee_per_copy ASC, name ASC;


-- ============================================================================
-- 7. GROUP BY
-- Summarize requests and payments.
-- ============================================================================

-- 7A. Count document requests by status.
SELECT status, COUNT(*) AS total_requests
FROM document_requests
GROUP BY status
ORDER BY total_requests DESC;

-- 7B. Count payment records and sum their amounts by gateway status.
-- The sum is grouped by gateway status; it is not limited to verified payments.
SELECT
    gateway,
    COUNT(*) AS total_payments,
    COALESCE(SUM(amount), 0) AS total_amount
FROM payments
GROUP BY gateway
ORDER BY gateway;

-- 7C. Count document requests per student.
SELECT
    u.school_id,
    u.full_name,
    COUNT(r.id) AS total_requests
FROM users AS u
JOIN document_requests AS r ON r.student_id = u.id
WHERE u.role = 'student'
GROUP BY u.id, u.school_id, u.full_name
ORDER BY total_requests DESC;


-- ============================================================================
-- 8. DASHBOARD QUERIES
-- These views are defined in the official CAMPACT schema.
-- ============================================================================

-- 8A. Student dashboard summary for all students.
SELECT *
FROM v_student_dashboard
ORDER BY student_id;

-- 8B. Student dashboard summary for one student.
-- The v_student_dashboard view includes the student_id column.
-- school_id is unique in users, so this subquery returns at most one user ID.
SELECT *
FROM v_student_dashboard
WHERE student_id = (
    SELECT id
    FROM users
    WHERE school_id = 'DEMO-STUD-001'
      AND role = 'student'
);

-- 8C. Accounting dashboard.
SELECT *
FROM v_accounting_dashboard;

-- 8D. Registrar dashboard.
SELECT *
FROM v_registrar_dashboard;

-- 8E. Admin dashboard.
SELECT *
FROM v_admin_dashboard;

-- 8F. Request progress tracker.
SELECT *
FROM v_request_tracker
ORDER BY request_id;

-- 8G. Transaction monitoring.
SELECT *
FROM v_transaction_monitor
ORDER BY updated_at DESC;


-- ============================================================================
-- END OF CAMPACT SQL QUERIES
-- ============================================================================
