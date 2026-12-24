-- Stage 11: security monitoring. Alerts are found by rules over records that already exist.
-- No existing row changes, and no ledger, recovery or audit guarantee is altered.

create table security_alert (
    id                uuid        primary key default gen_random_uuid(),
    -- null: about the server itself (refused sign-ins nobody can be matched to). No endpoint returns those.
    organization_id   uuid        references organization (id),
    rule              text        not null,
    severity          text        not null,
    -- What the alert is about, so that the same thing is never reported twice while it is open.
    subject_key       text        not null,
    status            text        not null default 'open',
    resolution        text,
    resolved_by       uuid        references app_user (id),
    resolved_at       timestamptz,
    -- When the activity happened, as the source records it.
    first_activity_at timestamptz not null,
    last_activity_at  timestamptz not null,
    -- How far into the evidence this alert has read, in the database's recording time.
    covered_until     timestamptz not null,
    detected_at       timestamptz not null default clock_timestamp(),
    occurrences       integer     not null,
    -- Built by the server from records: identifiers, quantities and times. No token, email or address.
    evidence          jsonb       not null,
    constraint security_alert_rule check (rule ~ '^[A-Z_]{3,40}$'),
    constraint security_alert_severity check (severity in ('high', 'medium', 'low')),
    constraint security_alert_subject_length check (length(subject_key) between 1 and 160),
    constraint security_alert_status check (status in ('open', 'resolved')),
    constraint security_alert_resolution check (resolution is null or resolution in ('expected', 'handled', 'false_alarm', 'corrected')),
    constraint security_alert_resolved_consistent check (
        (status = 'open' and resolution is null and resolved_at is null and resolved_by is null)
        or (status = 'resolved' and resolution is not null and resolved_at is not null and (resolved_by is not null or resolution = 'corrected'))),
    constraint security_alert_occurrences_positive check (occurrences > 0),
    constraint security_alert_evidence_object check (jsonb_typeof(evidence) = 'object' and length(evidence::text) <= 8000)
);
create unique index security_alert_one_open
    on security_alert (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), rule, subject_key) where status = 'open';
create index security_alert_org on security_alert (organization_id, status, last_activity_at desc);

comment on table security_alert is 'Findings of the detection rules. Evidence of behaviour, not proof of intent.';

-- How far each workspace (or 'server') has been scanned. Operational state, overwritten.
create table security_scan (
    scope         text        primary key,
    last_sequence bigint      not null default 0,
    scanned_until timestamptz not null,
    constraint security_scan_scope_length check (length(scope) between 1 and 40)
);

create function guard_security_alert() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'resolved' or old.resolved_at > clock_timestamp() - interval '30 days' then
      raise exception 'security_alert: only alerts resolved more than 30 days ago may be removed' using errcode = '23514';
    end if;
    return old;
  end if;
  if old.status = 'resolved' then
    raise exception 'security_alert: a resolved alert does not change' using errcode = '23514';
  end if;
  if (new.id, new.organization_id, new.rule, new.subject_key, new.detected_at)
     is distinct from (old.id, old.organization_id, old.rule, old.subject_key, old.detected_at) then
    raise exception 'security_alert: what an alert is about does not change' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger security_alert_guard before update or delete on security_alert
  for each row execute function guard_security_alert();
create trigger security_alert_no_truncate before truncate on security_alert
  for each statement execute function reject_history_change();

-- Retention. Security events stay append-only for the application, which still has no right to
-- delete them. Old ones are removed by one function that runs with the owner's rights and never
-- touches anything newer than 30 days, whatever it is asked. The triggers enforce the same floor
-- against the owner's own statements.
drop trigger security_event_no_delete on security_event;

create function keep_recent_security_events() returns trigger language plpgsql as $$
begin
  if old.last_seen_at > clock_timestamp() - interval '30 days' then
    raise exception 'security_event is append-only: records newer than 30 days cannot be removed' using errcode = '23514';
  end if;
  return old;
end;
$$;

create trigger security_event_keep_recent before delete on security_event
  for each row execute function keep_recent_security_events();

create function remove_expired_security_records(event_days integer, alert_days integer) returns integer
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  events integer;
  alerts integer;
begin
  delete from security_event where last_seen_at < clock_timestamp() - make_interval(days => greatest(event_days, 30));
  get diagnostics events = row_count;
  delete from security_alert
    where status = 'resolved' and resolved_at < clock_timestamp() - make_interval(days => greatest(alert_days, 30));
  get diagnostics alerts = row_count;
  return events + alerts;
end;
$$;
revoke all on function remove_expired_security_records(integer, integer) from public;

alter table audit_event drop constraint audit_event_action;
alter table audit_event add constraint audit_event_action check (action in (
    'inventory.fact_recorded', 'inventory.movement_executed', 'recovery.approved', 'recovery.compensation_created',
    'workspace.starter_dataset_loaded', 'security.alert_resolved', 'security.export_created'));

grant select, insert, update on security_alert to rewind_runtime;
grant select, insert, update on security_scan to rewind_runtime;
grant execute on function remove_expired_security_records(integer, integer) to rewind_runtime;
