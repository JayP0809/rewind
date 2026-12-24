-- Stage 10: security hardening. Two new tables and no change to any existing row.
--
-- rate_limit_counter: request budgets for changes, so a restart does not reset them. It is
-- operational state, not history: rows are overwritten and removed.
--
-- security_event: structured security evidence, collected for the monitoring of Stage 11. Nothing
-- reads it yet. It holds no token, email address, network address or request content; a person who
-- has no account is identified only by a SHA-256 of the provider's issuer and subject. Repeats in
-- the same five minutes are counted on one row, so a flood cannot grow the table without bound.
-- Rows cannot be rewritten or deleted by the application; only their counter can grow.

create table rate_limit_counter (
    bucket  text        primary key,
    ends_at timestamptz not null,
    used    integer     not null,
    constraint rate_limit_counter_bucket_length check (length(bucket) between 1 and 120),
    constraint rate_limit_counter_used_positive check (used > 0)
);
create index rate_limit_counter_ends_at on rate_limit_counter (ends_at);

create table security_event (
    id              bigint      generated always as identity primary key,
    window_start    timestamptz not null,
    bucket          text        not null,
    category        text        not null,
    reason          text        not null,
    subject_hash    text,
    user_id         uuid        references app_user (id),
    organization_id uuid        references organization (id),
    permission      text,
    detail          text,
    occurrences     integer     not null default 1,
    first_seen_at   timestamptz not null default clock_timestamp(),
    last_seen_at    timestamptz not null default clock_timestamp(),
    -- The database login that wrote the row: an owner's manual change stands out.
    db_user         text        not null default current_user,
    constraint security_event_one_per_bucket unique (window_start, bucket),
    constraint security_event_category check (category in ('authentication', 'access', 'limit', 'account', 'collector')),
    constraint security_event_reason check (reason ~ '^[A-Z_]{3,40}$'),
    constraint security_event_subject_hash check (subject_hash is null or subject_hash ~ '^[0-9a-f]{64}$'),
    constraint security_event_occurrences_positive check (occurrences > 0),
    constraint security_event_detail_length check (detail is null or length(detail) <= 64)
);
create index security_event_recorded on security_event (last_seen_at);
create index security_event_org on security_event (organization_id, last_seen_at) where organization_id is not null;

comment on table security_event is 'Security evidence for monitoring (Stage 11). Append-only apart from a growing counter.';

create function reject_security_event_rewrite() returns trigger language plpgsql as $$
begin
  if (to_jsonb(new) - 'occurrences' - 'last_seen_at') is distinct from (to_jsonb(old) - 'occurrences' - 'last_seen_at')
     or new.occurrences < old.occurrences or new.last_seen_at < old.last_seen_at then
    raise exception 'security_event is append-only: only its counter may grow' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger security_event_counter_only before update on security_event
  for each row execute function reject_security_event_rewrite();
create trigger security_event_no_delete before delete on security_event
  for each row execute function reject_history_change();
create trigger security_event_no_truncate before truncate on security_event
  for each statement execute function reject_history_change();

-- Account and membership changes are recorded by the database itself, in the same transaction, so
-- a change made by hand (there is deliberately no suspension endpoint) is recorded too.
create function record_account_change() returns trigger language plpgsql as $$
declare
  what text;
begin
  if tg_op = 'INSERT' then
    what := 'ACCOUNT_CREATED';
  elsif new.status is distinct from old.status then
    what := 'ACCOUNT_' || upper(new.status);
  else
    return new;
  end if;
  insert into security_event (window_start, bucket, category, reason, user_id)
  values (date_trunc('minute', clock_timestamp()), 'lifecycle|' || gen_random_uuid(), 'account', what, new.id);
  return new;
end;
$$;

create function record_membership_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into security_event (window_start, bucket, category, reason, user_id, organization_id, detail)
    values (date_trunc('minute', clock_timestamp()), 'lifecycle|' || gen_random_uuid(), 'account', 'MEMBERSHIP_ADDED', new.user_id, new.organization_id, new.role);
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into security_event (window_start, bucket, category, reason, user_id, organization_id, detail)
    values (date_trunc('minute', clock_timestamp()), 'lifecycle|' || gen_random_uuid(), 'account', 'MEMBERSHIP_' || upper(new.status), new.user_id,
            new.organization_id, new.role);
  end if;
  if new.role is distinct from old.role then
    insert into security_event (window_start, bucket, category, reason, user_id, organization_id, detail)
    values (date_trunc('minute', clock_timestamp()), 'lifecycle|' || gen_random_uuid(), 'account', 'ROLE_CHANGED', new.user_id, new.organization_id, new.role);
  end if;
  return new;
end;
$$;

create trigger app_user_security_event after insert or update on app_user
  for each row execute function record_account_change();
create trigger organization_membership_security_event after insert or update on organization_membership
  for each row execute function record_membership_change();

grant select, insert, update, delete on rate_limit_counter to rewind_runtime;
grant select, insert on security_event to rewind_runtime;
grant update (occurrences, last_seen_at) on security_event to rewind_runtime;
grant usage on all sequences in schema public to rewind_runtime;
