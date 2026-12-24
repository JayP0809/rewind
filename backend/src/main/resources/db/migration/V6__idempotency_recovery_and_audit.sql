-- Stage 9.3: idempotency, reviewed recovery previews, persistent recovery records, audit
-- records and durable rejection evidence. V1 to V5 are unchanged.
--
-- Concurrency model (ARCHITECTURE.md, Stage 9.3): every state-changing operation of an
-- organization first locks that organization's event_stream row (lock_event_stream), so
-- writes of one organization are serialized in commit order and different organizations
-- never wait for each other. The constraints below are the final protection if a code path
-- ever forgets the lock.

-- Keys that let later tables reference events exactly.
alter table inventory_event add constraint inventory_event_org_id_unique unique (organization_id, id);
-- Lets a recovery record prove, by foreign key, that its compensation neutralizes its flagged event.
alter table inventory_event add constraint inventory_event_compensation_link unique (organization_id, id, compensates_event_id);
-- Lets a recovery record prove, by foreign key, that its flagged event is the incident's flagged event.
alter table incident_event add constraint incident_event_role_link unique (organization_id, incident_id, role, event_id);

-- A reviewed recovery plan, issued by the server. Approval names it by id and must present the
-- same plan digest; the server then re-derives the plan from the current state and refuses it
-- if anything relevant changed. Stored, never edited; "used" is derived from recovery_record.
create table recovery_preview (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organization (id),
  incident_id bigint not null,
  position_id bigint not null,
  original_event_id bigint not null,
  flagged_event_id bigint not null,
  -- Versions the plan was computed from: the position's last sequence (binding) and the
  -- organization's latest sequence (informational).
  position_version bigint not null check (position_version > 0),
  stream_sequence bigint not null check (stream_sequence >= position_version),
  proposed_transaction_id text not null
    constraint recovery_preview_transaction_id_format check (proposed_transaction_id ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$' and length(proposed_transaction_id) <= 64),
  compensation_quantity integer not null check (compensation_quantity <> 0),
  before_quantity bigint not null,
  after_quantity bigint not null,
  constraint recovery_preview_arithmetic check (after_quantity = before_quantity + compensation_quantity),
  evidence_state text not null constraint recovery_preview_evidence_state check (evidence_state in ('corroborates', 'contradicts', 'missing')),
  -- Physical counts of the position's zone with id <= evidence_through_count_id, and their digest.
  evidence_through_count_id bigint not null check (evidence_through_count_id >= 0),
  evidence_digest text not null check (evidence_digest ~ '^[0-9a-f]{64}$'),
  -- Digest of every event of the position up to position_version.
  history_digest text not null check (history_digest ~ '^[0-9a-f]{64}$'),
  plan_digest text not null check (plan_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  constraint recovery_preview_expiry_after_creation check (expires_at > created_at),
  actor_kind text not null constraint recovery_preview_actor_kind check (actor_kind in ('development', 'test', 'system', 'authenticated')),
  actor_id text not null check (length(actor_id) between 1 and 120),
  correlation_id uuid not null,
  foreign key (organization_id, incident_id, position_id) references incident (organization_id, id, position_id),
  foreign key (organization_id, original_event_id, position_id) references inventory_event (organization_id, id, position_id),
  foreign key (organization_id, flagged_event_id, position_id) references inventory_event (organization_id, id, position_id),
  unique (organization_id, id),
  unique (organization_id, id, incident_id)
);
create index recovery_preview_incident on recovery_preview (organization_id, incident_id);

-- One applied recovery. The foreign keys prove: the preview was for this incident, the flagged
-- event is the incident's flagged event, and the compensation neutralizes exactly that event.
create table recovery_record (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organization (id),
  incident_id bigint not null,
  preview_id uuid not null,
  flagged_role text not null default 'flagged' check (flagged_role = 'flagged'),
  flagged_event_id bigint not null,
  compensation_event_id bigint not null,
  before_quantity bigint not null,
  after_quantity bigint not null,
  evidence_state text not null constraint recovery_record_evidence_state check (evidence_state in ('corroborates', 'missing')),
  -- An approval of a plan without SKU-level evidence must say so explicitly.
  evidence_acknowledged boolean not null,
  constraint recovery_record_missing_evidence_acknowledged check (evidence_state <> 'missing' or evidence_acknowledged),
  verification jsonb not null check (jsonb_typeof(verification) = 'object'),
  actor_kind text not null constraint recovery_record_actor_kind check (actor_kind in ('development', 'test', 'system', 'authenticated')),
  actor_id text not null check (length(actor_id) between 1 and 120),
  correlation_id uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id, preview_id, incident_id) references recovery_preview (organization_id, id, incident_id),
  constraint recovery_record_flagged_event foreign key (organization_id, incident_id, flagged_role, flagged_event_id)
    references incident_event (organization_id, incident_id, role, event_id),
  constraint recovery_record_compensation foreign key (organization_id, compensation_event_id, flagged_event_id)
    references inventory_event (organization_id, id, compensates_event_id),
  constraint recovery_record_one_per_incident unique (organization_id, incident_id),
  constraint recovery_record_one_per_preview unique (organization_id, preview_id),
  constraint recovery_record_one_per_compensation unique (organization_id, compensation_event_id),
  unique (organization_id, id)
);

-- A committed result of an idempotent operation. Written in the same transaction as the effect,
-- so a rolled-back attempt leaves nothing. Scope: (organization, operation, key).
create table idempotency_record (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  operation text not null
    constraint idempotency_record_operation check (operation in ('inventory.record_fact', 'inventory.execute_movement', 'recovery.approve')),
  idempotency_key text not null constraint idempotency_record_key_format check (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  event_id bigint,
  recovery_id uuid,
  constraint idempotency_record_has_effect check (event_id is not null or recovery_id is not null),
  correlation_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id, event_id) references inventory_event (organization_id, id),
  foreign key (organization_id, recovery_id) references recovery_record (organization_id, id),
  constraint idempotency_record_key_unique unique (organization_id, operation, idempotency_key)
);

-- Successful sensitive operations, committed atomically with the operation they describe.
create table audit_event (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  schema_version smallint not null default 1 constraint audit_event_schema_version check (schema_version = 1),
  recorded_at timestamptz not null default clock_timestamp(),
  action text not null constraint audit_event_action check (action in (
    'inventory.fact_recorded', 'inventory.movement_executed', 'recovery.approved', 'recovery.compensation_created')),
  outcome text not null constraint audit_event_outcome check (outcome = 'succeeded'),
  actor_kind text not null constraint audit_event_actor_kind check (actor_kind in ('development', 'test', 'system', 'authenticated')),
  actor_id text not null check (length(actor_id) between 1 and 120),
  correlation_id uuid not null,
  idempotency_key text,
  event_id bigint,
  recovery_id uuid,
  incident_id bigint,
  details jsonb not null check (jsonb_typeof(details) = 'object'),
  foreign key (organization_id, event_id) references inventory_event (organization_id, id),
  foreign key (organization_id, recovery_id) references recovery_record (organization_id, id),
  foreign key (organization_id, incident_id) references incident (organization_id, id)
);
create index audit_event_org_recorded on audit_event (organization_id, recorded_at);
create index audit_event_recovery on audit_event (organization_id, recovery_id) where recovery_id is not null;

-- Rejected and failed operations: security and conflict evidence. Written in its own short
-- transaction after the business transaction has rolled back, so it can never carry a partial
-- business change, and it is never a claim that anything succeeded.
create table operation_rejection (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  recorded_at timestamptz not null default clock_timestamp(),
  operation text not null check (length(operation) between 1 and 64),
  reason text not null check (reason ~ '^[A-Z_]{3,40}$'),
  retryable boolean not null,
  actor_kind text not null constraint operation_rejection_actor_kind check (actor_kind in ('development', 'test', 'system', 'authenticated')),
  actor_id text not null check (length(actor_id) between 1 and 120),
  correlation_id uuid not null,
  idempotency_key text check (length(idempotency_key) <= 128),
  subject text check (length(subject) <= 120),
  details jsonb not null check (jsonb_typeof(details) = 'object')
);
create index operation_rejection_org_recorded on operation_rejection (organization_id, recorded_at);

create trigger recovery_preview_append_only before update or delete on recovery_preview
  for each row execute function reject_history_change();
create trigger recovery_preview_no_truncate before truncate on recovery_preview
  for each statement execute function reject_history_change();
create trigger recovery_record_append_only before update or delete on recovery_record
  for each row execute function reject_history_change();
create trigger recovery_record_no_truncate before truncate on recovery_record
  for each statement execute function reject_history_change();
create trigger idempotency_record_append_only before update or delete on idempotency_record
  for each row execute function reject_history_change();
create trigger idempotency_record_no_truncate before truncate on idempotency_record
  for each statement execute function reject_history_change();
create trigger audit_event_append_only before update or delete on audit_event
  for each row execute function reject_history_change();
create trigger audit_event_no_truncate before truncate on audit_event
  for each statement execute function reject_history_change();
create trigger operation_rejection_append_only before update or delete on operation_rejection
  for each row execute function reject_history_change();
create trigger operation_rejection_no_truncate before truncate on operation_rejection
  for each statement execute function reject_history_change();

grant select, insert on recovery_preview, recovery_record, idempotency_record, audit_event, operation_rejection to rewind_runtime;
grant usage on all sequences in schema public to rewind_runtime;
