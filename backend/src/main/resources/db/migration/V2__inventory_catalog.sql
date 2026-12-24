-- Stage 9.2: runtime role, per-organization event stream and the inventory catalog.
--
-- Ownership: every business row carries organization_id. Child tables reference
-- parents through composite keys (organization_id, id), so a row can never point
-- at another organization's facility, zone, product or position, whatever the
-- application does.
--
-- Responsibilities: migrations run as the schema owner. The application runs as
-- a login that is a member of rewind_runtime, which gets only the privileges
-- granted in these migrations (no UPDATE or DELETE on history, no DDL).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'rewind_runtime') then
    create role rewind_runtime nologin;
  end if;
end
$$;

grant usage on schema public to rewind_runtime;

-- One row per organization: the authoritative recorded sequence and the latest
-- recorded time. Appends lock this row, which serializes them per organization
-- (see V3 and ARCHITECTURE.md "Recorded ordering").
create table event_stream (
  organization_id uuid primary key references organization (id),
  last_sequence bigint not null default 0 check (last_sequence >= 0),
  last_recorded_at timestamptz
);

insert into event_stream (organization_id) select id from organization;

create function create_event_stream() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into event_stream (organization_id) values (new.id);
  return new;
end
$$;

create trigger organization_event_stream after insert on organization
  for each row execute function create_event_stream();

create table facility (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  code text not null constraint facility_code_format check (code ~ '^[a-z0-9]{2,12}$'),
  display_name text not null constraint facility_display_name_length check (length(display_name) between 1 and 120),
  country_code char(2) not null constraint facility_country_code_format check (country_code ~ '^[A-Z]{2}$'),
  constraint facility_code_unique unique (organization_id, code),
  unique (organization_id, id)
);

create table zone (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  facility_id bigint not null,
  code text not null constraint zone_code_format check (code ~ '^[A-Z]{2,4}(-[A-Z0-9]{1,4})?$'),
  display_name text not null constraint zone_display_name_length check (length(display_name) between 1 and 120),
  kind text not null constraint zone_kind_supported check (kind in ('receiving', 'storage', 'picking', 'packing', 'dispatch')),
  -- Only storage and picking zones hold ledger stock; the others are activity areas.
  holds_stock boolean generated always as (kind in ('storage', 'picking')) stored,
  foreign key (organization_id, facility_id) references facility (organization_id, id),
  constraint zone_code_unique unique (organization_id, facility_id, code),
  unique (organization_id, facility_id, id, holds_stock)
);

create table product (
  id bigint generated always as identity primary key,
  organization_id uuid not null references organization (id),
  sku text not null constraint product_sku_format check (sku ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$' and length(sku) <= 32),
  display_name text not null constraint product_display_name_length check (length(display_name) between 1 and 160),
  -- Fictional unit cost in the demo's reporting currency, used only for value impact.
  unit_cost numeric(12, 2) not null constraint product_unit_cost_non_negative check (unit_cost >= 0),
  constraint product_sku_unique unique (organization_id, sku),
  unique (organization_id, id)
);

-- An inventory position is one SKU held in one stock zone: the unit that has an
-- opening balance, events, a projected balance and snapshot lines.
create table inventory_position (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  facility_id bigint not null,
  zone_id bigint not null,
  product_id bigint not null,
  zone_holds_stock boolean not null default true constraint inventory_position_stock_zone check (zone_holds_stock),
  foreign key (organization_id, facility_id, zone_id, zone_holds_stock)
    references zone (organization_id, facility_id, id, holds_stock),
  foreign key (organization_id, product_id) references product (organization_id, id),
  constraint inventory_position_unique unique (organization_id, zone_id, product_id),
  unique (organization_id, id)
);

create index inventory_position_facility on inventory_position (organization_id, facility_id);

grant select, insert on organization, facility, zone, product, inventory_position to rewind_runtime;
grant select on event_stream to rewind_runtime;
