-- Stage 9.4A: identity and organization membership.
--
-- A person is an application user. Who they are at the identity provider is a separate row that
-- is keyed by the provider's issuer and immutable subject, never by an email address (an email
-- can change or be reassigned; a subject cannot). Access to an organization exists only as an
-- explicit membership row: a valid sign-in alone grants access to nothing. Roles are stored here;
-- what each role may do (permissions) is defined in the application and documented in
-- ARCHITECTURE.md "Stage 9.4A".
--
-- Nothing here is deleted by the application: a membership is ended by changing its status, so
-- the record that someone once had access survives. Audit records (V6) refer to an authenticated
-- actor by app_user.id, the actor_kind 'authenticated' that V6 already reserved.

create table app_user (
    id           uuid        primary key,
    status       text        not null default 'active',
    display_name text,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    constraint app_user_status check (status in ('active', 'disabled')),
    constraint app_user_display_name_length check (display_name is null or length(display_name) between 1 and 120)
);

comment on table app_user is 'A person who can sign in to Rewind. Authoritative identity is in external_identity.';

create table external_identity (
    issuer     text        not null,
    subject    text        not null,
    user_id    uuid        not null references app_user (id),
    -- Display and contact hint only. Never used to find or authorize a user.
    email      text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (issuer, subject),
    constraint external_identity_issuer_length check (length(issuer) between 1 and 300),
    constraint external_identity_subject_length check (length(subject) between 1 and 255),
    constraint external_identity_email_length check (email is null or length(email) <= 320)
);

-- One provider identity per user for now: a second provider or linked account is a later decision.
create unique index external_identity_one_per_user on external_identity (user_id);

comment on table external_identity is 'Maps the identity provider''s issuer and immutable subject to an application user.';

create table organization_membership (
    id              uuid        primary key,
    organization_id uuid        not null references organization (id),
    user_id         uuid        not null references app_user (id),
    role            text        not null,
    status          text        not null default 'active',
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    constraint organization_membership_role check (role in ('viewer', 'operator', 'recovery_approver', 'administrator')),
    constraint organization_membership_status check (status in ('active', 'suspended', 'removed')),
    constraint organization_membership_one_per_user unique (organization_id, user_id)
);

create index organization_membership_user on organization_membership (user_id);

comment on table organization_membership is 'The only way a user gains access to an organization. Role and status are decided by the server.';

-- Every user owns at most one personal organization, and an organization is personal to at most
-- one user. This is the isolated workspace that account provisioning creates; it never refers to
-- Acme Logistics or any other existing organization.
create table personal_organization (
    user_id         uuid        primary key references app_user (id),
    organization_id uuid        not null unique references organization (id),
    created_at      timestamptz not null default now()
);

create function touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger app_user_touch before update on app_user
  for each row execute function touch_updated_at();
create trigger external_identity_touch before update on external_identity
  for each row execute function touch_updated_at();
create trigger organization_membership_touch before update on organization_membership
  for each row execute function touch_updated_at();

-- A person's identity and account links are never rewritten to another subject or user, and
-- memberships never move between organizations or users.
create function reject_external_identity_rekey() returns trigger language plpgsql as $$
begin
  if (new.issuer, new.subject, new.user_id) is distinct from (old.issuer, old.subject, old.user_id) then
    raise exception 'external_identity key and owner are immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function reject_membership_rekey() returns trigger language plpgsql as $$
begin
  if (new.organization_id, new.user_id) is distinct from (old.organization_id, old.user_id) then
    raise exception 'organization_membership organization and user are immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger external_identity_immutable_key before update on external_identity
  for each row execute function reject_external_identity_rekey();
create trigger organization_membership_immutable_key before update on organization_membership
  for each row execute function reject_membership_rekey();

-- Runtime access: read, create and update, but never delete or truncate.
grant select, insert, update on app_user, external_identity, organization_membership to rewind_runtime;
grant select, insert on personal_organization to rewind_runtime;
