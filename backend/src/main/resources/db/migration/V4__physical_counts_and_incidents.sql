-- Stage 9.2: physical inventory evidence and incident records.
--
-- Physical counts are evidence, kept apart from the ledger: nothing here changes
-- an event or a balance, and a later compensation never changes a count.

create table physical_count (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  count_ref text not null
    constraint physical_count_ref_format check (count_ref ~ '^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$' and length(count_ref) <= 64),
  facility_id bigint not null,
  zone_id bigint not null,
  -- Set only when the count really was of one SKU. A whole-zone count is never split by SKU here.
  product_id bigint,
  scope text not null constraint physical_count_scope_supported check (scope in ('zone', 'position')),
  counted_quantity integer not null constraint physical_count_quantity_bounds check (counted_quantity between 0 and 10000000),
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  source text not null constraint physical_count_source_length check (length(source) between 1 and 200),
  zone_holds_stock boolean not null default true check (zone_holds_stock),
  constraint physical_count_scope_matches check ((scope = 'position') = (product_id is not null)),
  constraint physical_count_observed_not_after_recorded check (observed_at <= recorded_at),
  foreign key (organization_id, facility_id, zone_id, zone_holds_stock)
    references zone (organization_id, facility_id, id, holds_stock),
  -- A SKU-level count must be of a position that exists in that zone (not checked when product_id is null).
  foreign key (organization_id, zone_id, product_id) references inventory_position (organization_id, zone_id, product_id),
  constraint physical_count_ref_unique unique (organization_id, count_ref),
  unique (organization_id, id)
);

create index physical_count_zone_time on physical_count (organization_id, zone_id, observed_at);

create table incident (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  incident_ref text not null constraint incident_ref_format check (incident_ref ~ '^INC-[A-Z0-9]{1,16}$'),
  -- Only the incident kind the platform detects today.
  kind text not null constraint incident_kind_supported check (kind = 'duplicate_posting'),
  title text not null constraint incident_title_length check (length(title) between 1 and 200),
  position_id bigint not null,
  detected_at timestamptz not null,
  detected_by text not null constraint incident_detected_by_length check (length(detected_by) between 1 and 120),
  recorded_at timestamptz not null default now(),
  foreign key (organization_id, position_id) references inventory_position (organization_id, id),
  constraint incident_ref_unique unique (organization_id, incident_ref),
  unique (organization_id, id),
  unique (organization_id, id, position_id)
);

-- Flagged events of an incident; each must be an event of the incident's own position.
create table incident_event (
  organization_id uuid not null,
  incident_id bigint not null,
  position_id bigint not null,
  event_id bigint not null,
  role text not null constraint incident_event_role_supported check (role in ('original', 'flagged')),
  primary key (incident_id, event_id),
  constraint incident_event_one_per_role unique (incident_id, role),
  foreign key (organization_id, incident_id, position_id) references incident (organization_id, id, position_id),
  constraint incident_event_same_position foreign key (organization_id, event_id, position_id)
    references inventory_event (organization_id, id, position_id)
);

create index incident_event_by_event on incident_event (organization_id, event_id);

-- Physical counts cited as evidence for an incident.
create table incident_count (
  organization_id uuid not null,
  incident_id bigint not null,
  count_id bigint not null,
  primary key (incident_id, count_id),
  foreign key (organization_id, incident_id) references incident (organization_id, id),
  foreign key (organization_id, count_id) references physical_count (organization_id, id)
);

-- Evidence and detection records are append-only too. Incident lifecycle changes
-- (review, recovery) will be new records in later stages, not edits.
create trigger physical_count_append_only before update or delete on physical_count
  for each row execute function reject_history_change();
create trigger physical_count_no_truncate before truncate on physical_count
  for each statement execute function reject_history_change();
create trigger incident_append_only before update or delete on incident
  for each row execute function reject_history_change();
create trigger incident_no_truncate before truncate on incident
  for each statement execute function reject_history_change();
create trigger incident_event_append_only before update or delete on incident_event
  for each row execute function reject_history_change();
create trigger incident_event_no_truncate before truncate on incident_event
  for each statement execute function reject_history_change();
create trigger incident_count_append_only before update or delete on incident_count
  for each row execute function reject_history_change();
create trigger incident_count_no_truncate before truncate on incident_count
  for each statement execute function reject_history_change();

grant select, insert on physical_count, incident, incident_event, incident_count to rewind_runtime;
grant usage on all sequences in schema public to rewind_runtime;
