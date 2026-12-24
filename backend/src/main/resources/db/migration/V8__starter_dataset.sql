-- Stage 9.4B: the fictional starter dataset of a personal workspace.
--
-- One row per workspace that loaded it, which makes the operation idempotent. The foreign key to
-- personal_organization means the database itself refuses starter data for any other organization.
-- Loading is audited, so the audit action list gains one value. Existing rows are unchanged.

create table starter_dataset (
    organization_id uuid        primary key references personal_organization (organization_id),
    dataset         text        not null,
    loaded_by       uuid        not null references app_user (id),
    events          integer     not null,
    loaded_at       timestamptz not null default clock_timestamp(),
    correlation_id  uuid        not null,
    constraint starter_dataset_supported check (dataset = 'acme-logistics.v1'),
    constraint starter_dataset_events_positive check (events > 0)
);

comment on table starter_dataset is 'Which personal workspaces loaded the fictional starter data.';

create trigger starter_dataset_append_only before update or delete on starter_dataset
  for each row execute function reject_history_change();
create trigger starter_dataset_no_truncate before truncate on starter_dataset
  for each statement execute function reject_history_change();

grant select, insert on starter_dataset to rewind_runtime;

alter table audit_event drop constraint audit_event_action;
alter table audit_event add constraint audit_event_action check (action in (
    'inventory.fact_recorded', 'inventory.movement_executed', 'recovery.approved', 'recovery.compensation_created',
    'workspace.starter_dataset_loaded'));
