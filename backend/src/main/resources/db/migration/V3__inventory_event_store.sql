-- Stage 9.2: the append-only operational event store, the current inventory
-- projection and historical snapshots.
--
-- Time convention: timestamptz stores an instant (UTC, microsecond precision).
-- occurred_at is when the business operation happened, as reported by its
-- source. recorded_at is when Rewind recorded it. sequence is the authoritative
-- recorded order within an organization: 1, 2, 3, ... without gaps, in commit
-- order. Historical reconstruction of "what was known" uses sequence only.

create table inventory_event (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  -- Assigned by inventory_event_assign(); a caller can never choose it.
  sequence bigint not null constraint inventory_event_sequence_positive check (sequence > 0),
  transaction_id text not null
    constraint inventory_event_transaction_id_format check (transaction_id ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$' and length(transaction_id) <= 64),
  event_type text not null constraint inventory_event_type_supported
    check (event_type in ('opening_balance', 'receipt', 'sale', 'adjustment', 'transfer_out', 'transfer_in', 'compensation')),
  schema_version smallint not null constraint inventory_event_schema_version_supported check (schema_version = 1),
  position_id bigint not null,
  -- Signed whole units. Bounds follow the supported domain (single postings far below a million units).
  quantity integer not null constraint inventory_event_quantity_bounds check (quantity between -1000000 and 1000000),
  document_ref text
    constraint inventory_event_document_ref_format check (document_ref ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$' and length(document_ref) <= 64),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null,
  -- The actor named by the source system (a scanner, an integration, a person's name). Not an authenticated identity.
  reported_actor text constraint inventory_event_reported_actor_length check (length(reported_actor) between 1 and 120),
  counterparty text constraint inventory_event_counterparty_length check (length(counterparty) between 1 and 160),
  compensates_event_id bigint,
  foreign key (organization_id, position_id) references inventory_position (organization_id, id),
  -- A compensation targets an event of the same organization and the same position.
  constraint inventory_event_compensation_same_position foreign key (organization_id, compensates_event_id, position_id)
    references inventory_event (organization_id, id, position_id),
  constraint inventory_event_sequence_unique unique (organization_id, sequence),
  constraint inventory_event_transaction_id_unique unique (organization_id, transaction_id),
  unique (organization_id, id, position_id),
  constraint inventory_event_effect_sign check (
    case event_type
      when 'opening_balance' then quantity >= 0
      when 'receipt' then quantity > 0
      when 'transfer_in' then quantity > 0
      when 'sale' then quantity < 0
      when 'transfer_out' then quantity < 0
      else quantity <> 0
    end),
  constraint inventory_event_compensation_target check ((event_type = 'compensation') = (compensates_event_id is not null)),
  constraint inventory_event_document_required check (event_type = 'opening_balance' or document_ref is not null),
  constraint inventory_event_occurred_not_after_recorded check (occurred_at <= recorded_at)
);

-- At most one opening balance per position, and at most one compensation per event.
create unique index inventory_event_one_opening on inventory_event (organization_id, position_id) where event_type = 'opening_balance';
create unique index inventory_event_one_compensation on inventory_event (organization_id, compensates_event_id) where compensates_event_id is not null;
-- Per-position replay up to a boundary, without visiting the table for the summed columns.
create index inventory_event_position_sequence on inventory_event (organization_id, position_id, sequence) include (event_type, quantity);
-- Resolving a recorded time to a sequence (recorded_at never decreases along the sequence).
create index inventory_event_recorded_at on inventory_event (organization_id, recorded_at) include (sequence);

-- Allocates the recorded sequence and checks the invariants that need other rows.
-- SECURITY DEFINER: the runtime role has no privilege on event_stream beyond SELECT,
-- so it cannot move the counter; only this function can.
create function inventory_event_assign() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  stream event_stream%rowtype;
  target inventory_event%rowtype;
  recorded timestamptz;
begin
  if new.sequence is not null then
    raise exception 'the recorded sequence is assigned by the event store'
      using errcode = 'check_violation', constraint = 'inventory_event_sequence_assigned';
  end if;

  -- Row lock held until commit: appends for one organization are serialized, so the
  -- sequence order is the commit order and a rolled-back append leaves no gap.
  select * into stream from event_stream where organization_id = new.organization_id for update;
  if not found then
    raise exception 'organization % has no event stream', new.organization_id using errcode = 'foreign_key_violation';
  end if;

  recorded := coalesce(new.recorded_at, greatest(clock_timestamp(), coalesce(stream.last_recorded_at, '-infinity'::timestamptz)));
  if stream.last_recorded_at is not null and recorded < stream.last_recorded_at then
    raise exception 'recorded_at % is earlier than the latest recorded event (%)', recorded, stream.last_recorded_at
      using errcode = 'check_violation', constraint = 'inventory_event_recorded_order';
  end if;

  if new.event_type = 'opening_balance' and exists (
      select 1 from inventory_event e where e.organization_id = new.organization_id and e.position_id = new.position_id) then
    raise exception 'an opening balance must be the first event of its position'
      using errcode = 'check_violation', constraint = 'inventory_event_opening_first';
  end if;

  if new.event_type = 'compensation' then
    select * into target from inventory_event e where e.organization_id = new.organization_id and e.id = new.compensates_event_id;
    if found then
      if target.event_type in ('compensation', 'opening_balance') then
        raise exception 'only a movement can be compensated'
          using errcode = 'check_violation', constraint = 'inventory_event_compensation_target_type';
      end if;
      if new.quantity <> -target.quantity then
        raise exception 'a compensation must exactly neutralize its target (% needs %)', target.transaction_id, -target.quantity
          using errcode = 'check_violation', constraint = 'inventory_event_compensation_exact';
      end if;
    end if;
  end if;

  update event_stream set last_sequence = stream.last_sequence + 1, last_recorded_at = recorded
    where organization_id = new.organization_id;
  new.sequence := stream.last_sequence + 1;
  new.recorded_at := recorded;
  return new;
end
$$;

create trigger inventory_event_assign before insert on inventory_event
  for each row execute function inventory_event_assign();

-- Recorded history is append-only. Applies to every role, including the owner,
-- until a privileged user deliberately disables the trigger (see ARCHITECTURE.md).
create function reject_history_change() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, tg_op
    using errcode = 'RW001', hint = 'Record a new event (for example a compensation) instead.';
end
$$;

create trigger inventory_event_append_only before update or delete on inventory_event
  for each row execute function reject_history_change();
create trigger inventory_event_no_truncate before truncate on inventory_event
  for each statement execute function reject_history_change();

-- Lets a projection rebuild wait for in-flight appends and block new ones until it commits.
create function lock_event_stream(org uuid) returns bigint
  language sql security definer set search_path = public, pg_temp as $$
  select last_sequence from event_stream where organization_id = org for update
$$;
revoke execute on function lock_event_stream(uuid) from public;

-- Current inventory: derived from the events, updated in the same transaction as
-- each append, and rebuildable from the events at any time.
create table inventory_balance (
  organization_id uuid not null,
  position_id bigint not null,
  -- Null when no opening balance is recorded: the balance is then unknown, never zero.
  opening_quantity bigint constraint inventory_balance_opening_non_negative check (opening_quantity >= 0),
  net_change bigint not null,
  quantity bigint generated always as (opening_quantity + net_change) stored,
  last_sequence bigint not null check (last_sequence > 0),
  event_count integer not null check (event_count > 0),
  primary key (organization_id, position_id),
  foreign key (organization_id, position_id) references inventory_position (organization_id, id)
);

-- Historical snapshots: per-position totals of every event up to and including
-- `sequence`. Derived and replaceable; the events remain the source of truth.
create table inventory_snapshot (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  sequence bigint not null check (sequence > 0),
  schema_version smallint not null constraint inventory_snapshot_schema_version_supported check (schema_version = 1),
  position_count integer not null check (position_count >= 0),
  -- SHA-256 over the canonical content (see SnapshotService); checked before every use.
  checksum text not null constraint inventory_snapshot_checksum_format check (checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  constraint inventory_snapshot_unique unique (organization_id, sequence, schema_version),
  unique (organization_id, id)
);

create table inventory_snapshot_line (
  organization_id uuid not null,
  snapshot_id bigint not null,
  position_id bigint not null,
  opening_quantity bigint check (opening_quantity >= 0),
  net_change bigint not null,
  last_sequence bigint not null check (last_sequence > 0),
  event_count integer not null check (event_count > 0),
  primary key (snapshot_id, position_id),
  foreign key (organization_id, snapshot_id) references inventory_snapshot (organization_id, id) on delete cascade,
  foreign key (organization_id, position_id) references inventory_position (organization_id, id)
);

grant select, insert on inventory_event to rewind_runtime;
grant select, insert, update, delete on inventory_balance to rewind_runtime;
grant select, insert, delete on inventory_snapshot, inventory_snapshot_line to rewind_runtime;
grant execute on function lock_event_stream(uuid) to rewind_runtime;
grant usage on all sequences in schema public to rewind_runtime;
