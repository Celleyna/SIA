# CAMPACT Database Documentation

**Project:** CAMPACT  
**Database Management System:** PostgreSQL  

---

## 1. Database Overview

The CAMPACT database is designed to support a student document request portal. It manages user accounts, student profiles, document requests, payment transactions, accounting verification, registrar processing, document releases, notifications, and system audit records.

The database uses PostgreSQL and organizes the CAMPACT application tables under the `campact` schema.

Payment processing is simulated through DemoWallet or recorded as over-the-counter payment.

## 2. Database Files

| File | Description |
|---|---|
| `schema.sql` | Creates the database schema, tables, relationships, constraints, functions, triggers, and views. |
| `seed.sql` | Inserts sample records for database testing and demonstration, including one demo-only free service. |
| `queries.sql` | Contains SQL operations such as INSERT, SELECT, JOIN, UPDATE, WHERE, ORDER BY, GROUP BY, and dashboard queries. |
| `database_documentation.md` | Documents the database structure and functionality. |

## 3. Database Tables

The CAMPACT database contains 19 tables.

| No. | Table Name | Description |
|---:|---|---|
| 1 | `users` | Stores user accounts, roles, email addresses, and account status. |
| 2 | `student_profiles` | Stores additional student information, including program. |
| 3 | `sessions` | Stores active user session records. |
| 4 | `password_resets` | Stores password reset tokens and expiration details. |
| 5 | `role_permissions` | Defines permissions assigned to user roles. |
| 6 | `services` | Stores available document services and corresponding fees. |
| 7 | `ticket_categories` | Stores document request ticket categories. |
| 8 | `document_requests` | Stores student document requests and request statuses. |
| 9 | `request_status_history` | Records changes in document request statuses. |
| 10 | `payments` | Stores payment transaction information and accounting verification status. |
| 11 | `payment_events` | Stores payment gateway event records. |
| 12 | `official_receipts` | Stores official receipt information. |
| 13 | `processing_steps` | Tracks registrar document processing checklist items. |
| 14 | `releases` | Stores document release records. |
| 15 | `exceptions` | Records payment disputes, failed payments, and request-related exceptions. |
| 16 | `announcements` | Stores system announcements. |
| 17 | `notifications` | Stores notifications sent to users. |
| 18 | `audit_logs` | Stores system activity and audit records. |
| 19 | `integration_status` | Stores the status of external and internal integrations. |

## 4. Primary Keys and Foreign Keys

Primary keys uniquely identify records in each table. Foreign keys establish relationships between related tables.

### Important Relationships

| Child Table | Foreign Key | Referenced Table |
|---|---|---|
| `student_profiles` | `user_id` | `users.id` |
| `sessions` | `user_id` | `users.id` |
| `password_resets` | `user_id` | `users.id` |
| `document_requests` | `student_id` | `users.id` |
| `document_requests` | `service_id` | `services.id` |
| `document_requests` | `ticket_category_id` | `ticket_categories.id` |
| `request_status_history` | `request_id` | `document_requests.id` |
| `request_status_history` | `changed_by` | `users.id` |
| `payments` | `request_id` | `document_requests.id` |
| `payments` | `verified_by` | `users.id` |
| `payment_events` | `payment_id` | `payments.id` |
| `official_receipts` | `payment_id` | `payments.id` |
| `official_receipts` | `issued_by` | `users.id` |
| `processing_steps` | `request_id` | `document_requests.id` |
| `releases` | `request_id` | `document_requests.id` |
| `releases` | `released_by` | `users.id` |
| `exceptions` | `request_id` | `document_requests.id` |
| `exceptions` | `payment_id` | `payments.id` |
| `announcements` | `posted_by` | `users.id` |
| `notifications` | `user_id` | `users.id` |
| `notifications` | `request_id` | `document_requests.id` |
| `audit_logs` | `user_id` | `users.id` |
| `payments` | `reversed_by` | `users.id` |
| `processing_steps` | `completed_by` | `users.id` |
| `exceptions` | `opened_by`, `resolved_by` | `users.id` |

Some relationships are optional, meaning their foreign key values may be NULL.

## 5. Constraints and Data Integrity

The database uses constraints to maintain data consistency and prevent invalid records.

- **PRIMARY KEY:** Uniquely identifies each record.
- **FOREIGN KEY:** Maintains relationships between tables.
- **UNIQUE:** Prevents duplicate values in designated columns.
- **NOT NULL:** Requires a value in designated columns.
- **CHECK:** Enforces specific data validation rules.
- **DEFAULT:** Provides automatic default values when applicable.

### Examples of Business Rules

- User school IDs must be unique.
- Student profiles must reference existing users.
- Document request copies must be between 1 and 20.
- Total request amount must equal fee per copy multiplied by the number of copies.
- A request placed on hold must have a hold reason.
- A verified payment must have an assigned verifier and verification timestamp.
- Only one live payment attempt per request is allowed under the partial unique index.
- A payment can have only one official receipt.

## 6. ENUM Types

The database uses PostgreSQL ENUM types for controlled values.

| ENUM Type | Purpose |
|---|---|
| `user_role` | Defines student, accounting, registrar, and admin roles. |
| `account_status` | Defines account status. |
| `request_status` | Defines document request status. |
| `payment_method` | Defines DemoWallet and over-the-counter payments. |
| `gateway_status` | Defines payment gateway status. |
| `verification_status` | Defines accounting verification status. |
| `exception_type` | Defines exception categories. |
| `exception_status` | Defines exception status. |
| `exception_action` | Defines actions taken for exceptions. |
| `release_method` | Defines document release method. |
| `integration_state` | Defines integration connection status. |

## 7. Database Functions and Triggers

The database uses functions and triggers to automate selected operations and enforce business rules.

| Function | Purpose |
|---|---|
| `touch_updated_at()` | Automatically updates the `updated_at` timestamp. |
| `block_audit_changes()` | Prevents updating or deleting audit records. |
| `log_request_status()` | Automatically records document request status changes. |
| `enforce_payment_lock()` | Prevents paid document requests from entering processing or release stages without verified payment. |
| `seed_processing_steps()` | Automatically creates three processing checklist steps when processing begins. |
| `enforce_checklist()` | Prevents a request from becoming ready for release while checklist items remain incomplete. |

## 8. Dashboard Views

The database provides six views for retrieving dashboard information.

| View Name | Purpose |
|---|---|
| `v_student_dashboard` | Displays student request statistics. |
| `v_accounting_dashboard` | Displays payment and accounting verification statistics. |
| `v_registrar_dashboard` | Displays request processing statistics. |
| `v_admin_dashboard` | Displays administrative statistics. |
| `v_request_tracker` | Displays document request progress. |
| `v_transaction_monitor` | Displays payment transaction monitoring information. |

## 9. SQL Execution Procedure

The recommended execution order on a new development database is:

1. Execute the DemoWallet `schema.sql` to create the `demowallet` schema. This is optional, but the seed and the optional foreign keys use it.
2. Execute the CAMPACT `schema.sql` to create the `campact` schema and database objects.
3. Execute `seed.sql` to insert sample data.
4. Create the first working administrator with `php backend/bootstrap-admin.php`.
5. Execute individual sections of `queries.sql` to test database operations.
6. Run validation queries to check primary keys, foreign keys, constraints, triggers, functions, views, and orphan records.

**Important:** `schema.sql` can only be executed once per database because it creates types and tables without `IF NOT EXISTS`. To start over on a development database, run `DROP SCHEMA campact CASCADE;` and repeat the steps above. Avoid repeatedly executing `seed.sql` and the INSERT statements in `queries.sql` on a populated database, because each run creates more records.

### Seed Data Notes

- Seeded requests read their fees from the `services` table, so they always match the Fee Guide prices in `schema.sql`.
- `seed.sql` adds a demo-only free service, *Credentials Service (Certification, Authentication, Verification) CAV/APOSTILLE*, with a fee of 0. It is used to test free requests that skip payment, including query 4B in `queries.sql`. Remove it if the Fee Guide adds a real free service.
- Seeded accounts use placeholder password hashes and cannot sign in.
- The seeded administrator is deactivated so that `bootstrap-admin.php` can create the real administrator. The bootstrap script refuses to run while an active administrator exists.

## 10. Database Validation

The following items must be checked before database handover:

- Verify that all 19 tables exist.
- Verify primary key and foreign key relationships.
- Inspect UNIQUE, NOT NULL, and CHECK constraints.
- Test database triggers and functions.
- Test all dashboard views.
- Check for orphan records and invalid relationships.
- Verify that document requests and payment records remain consistent.

Validation results should be recorded after the tests have been performed.

## 11. Payment Integration Notes

The current CAMPACT PostgreSQL schema uses DemoWallet as the simulated payment integration and also supports over-the-counter payments.

When the `demowallet` schema exists, `seed.sql` also creates the CAMPACT merchant wallet and a pending DemoWallet payment request for the seeded unpaid request, so that request can be paid in DemoWallet. The merchant wallet ID matches the one used by `backend/payments.php`.

Optional foreign key references to the `demowallet` schema are included as commented SQL statements in the schema file. These should only be enabled when the corresponding DemoWallet tables exist in the same PostgreSQL database.


**Document Status:** Initial documentation draft. Database validation results and final handover details must be updated after testing.
