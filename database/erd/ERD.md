# CAMPACT: Entity Relationship Diagram

**Database:** `campact_db`  
**Schema:** `campact`  
**DBMS:** PostgreSQL  

## Entity Relationship Diagram

The CAMPACT Entity Relationship Diagram (ERD) was created using **draw.io**. It illustrates the database tables, their attributes, primary keys, foreign keys, and relationships.

The diagram represents the database structure used for student document requests, payment transactions, Accounting verification, Registrar processing, document releases, and administrative monitoring.

### ERD File

- `CAMPACT_ERD.pdf` – Exported ERD for viewing and documentation.

## Relationships

Cardinality is written as **parent : child**.

- The left side shows how many parent rows each child row links to. `1` means the foreign key is required (`NOT NULL`). `0..1` means the foreign key is optional (nullable).
- The right side shows how many child rows one parent row can have. `0..N` means none or many, `1..N` means at least one, and `0..1` means at most one (the foreign key is `UNIQUE`).

| Relationship | Cardinality (parent : child) | Foreign key |
|---|---|---|
| users to student_profiles | 1 : 0..1 | `student_profiles.user_id` |
| users to sessions | 1 : 0..N | `sessions.user_id` |
| users to password_resets | 1 : 0..N | `password_resets.user_id` |
| services to document_requests | 1 : 0..N | `document_requests.service_id` |
| ticket_categories to document_requests | 0..1 : 0..N | `document_requests.ticket_category_id` |
| users to document_requests | 1 : 0..N | `document_requests.student_id` |
| document_requests to request_status_history | 1 : 1..N | `request_status_history.request_id` |
| users to request_status_history | 0..1 : 0..N | `request_status_history.changed_by` |
| document_requests to payments | 1 : 0..N | `payments.request_id` |
| users to payments (verification) | 0..1 : 0..N | `payments.verified_by` |
| users to payments (reversal) | 0..1 : 0..N | `payments.reversed_by` |
| payments to payment_events | 1 : 0..N | `payment_events.payment_id` |
| payments to official_receipts | 1 : 0..1 | `official_receipts.payment_id` |
| users to official_receipts | 1 : 0..N | `official_receipts.issued_by` |
| document_requests to processing_steps | 1 : 0..N | `processing_steps.request_id` |
| users to processing_steps | 0..1 : 0..N | `processing_steps.completed_by` |
| document_requests to releases | 1 : 0..1 | `releases.request_id` |
| users to releases | 1 : 0..N | `releases.released_by` |
| document_requests to exceptions | 1 : 0..N | `exceptions.request_id` |
| payments to exceptions | 0..1 : 0..N | `exceptions.payment_id` |
| users to exceptions (opened) | 0..1 : 0..N | `exceptions.opened_by` |
| users to exceptions (resolved) | 0..1 : 0..N | `exceptions.resolved_by` |
| users to announcements | 1 : 0..N | `announcements.posted_by` |
| users to notifications | 1 : 0..N | `notifications.user_id` |
| document_requests to notifications | 0..1 : 0..N | `notifications.request_id` |
| users to audit_logs | 0..1 : 0..N | `audit_logs.user_id` |

## Important Database Rules and Notes

- **Users and roles:** User roles are stored using the `user_role` ENUM type. There is no separate `roles` table.
- **Role permissions:** `role_permissions` uses a composite primary key consisting of `role` and `permission`. It has no foreign key relationship to `users`.
- **Student profiles:** `student_profiles.user_id` is both the primary key and a foreign key referencing `users.id`.
- **Document requests:** Each request belongs to one student and one service. Its `ticket_category_id` is optional.
- **Request status history:** Status changes are automatically recorded, including the initial status when a request is created, so every request has at least one history row. A NULL `changed_by` indicates a system or gateway-generated change.
- **Payments:** A request can have multiple payment attempts. A partial unique index permits only one live payment attempt per request.
- **Payment verification:** A successful gateway payment is not automatically considered verified. Accounting verification is required before paid document requests proceed to processing and release.
- **Official receipts:** Each payment can have at most one official receipt because `official_receipts.payment_id` is unique.
- **Registrar processing:** Processing steps are associated with document requests. Each request and step order combination must be unique.
- **Releases:** Each document request can have at most one release record because `releases.request_id` is unique.
- **Exceptions:** Payment-related exceptions require a payment reference. Other exception types may have a NULL `payment_id`.
- **Notifications and audit logs:** Some user and request references are optional. NULL user references can represent system-generated activity.
- **Audit logs:** The audit log is append-only. Database triggers prevent update and delete operations.
- **Integration status:** This table monitors integration services and does not have a foreign key to another CAMPACT table.
- **DemoWallet integration:** Payments use DemoWallet or over-the-counter methods. DemoWallet replaces PayMongo in the current v2 schema.

## ENUM Types

| ENUM type | Values |
|---|---|
| `user_role` | `student`, `accounting`, `registrar`, `admin` |
| `account_status` | `active`, `pending`, `deactivated` |
| `request_status` | `awaiting_payment`, `verifying_payment`, `processing`, `ready_for_release`, `released`, `incomplete`, `on_hold`, `cancelled` |
| `payment_method` | `demowallet`, `over_the_counter` |
| `gateway_status` | `pending`, `paid`, `failed`, `reversed` |
| `verification_status` | `none`, `pending`, `verified`, `rejected` |
| `exception_type` | `failed_payment`, `disputed_payment`, `incomplete_request`, `correction_requested` |
| `exception_status` | `open`, `resolved` |
| `exception_action` | `returned_to_student`, `escalated_to_accounting`, `resolved` |
| `release_method` | `pickup_registrar` |
| `integration_state` | `connected`, `online`, `degraded`, `offline` |

**Note:** ENUM types, views, functions, triggers, and sequences are database objects but are not represented as separate entity tables in the ERD.
