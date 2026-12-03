-- Superadmin stage 1, ship B (docs/PLATTFORM_KONSOLE.md "Usta, Worker und Superagent"): the agent records of every
-- business. Prepared migration ONLY. Never apply to production without review.
--
-- Owner decision 01.11.2026: every business has the subscription, so it gets its agent automatically: one Usta (the
-- tenant superadmin agent; outwardly it is only ever called "Usta") with one worker per area. Worker names exist only in
-- the backend. Everything starts and stays OFF (enabled = false) while the AI is off; nothing here runs an agent.
-- The platform's superagent sees an area of a business only where that business released it; IT is always released,
-- otherwise normally only IT. Only the data model with the grants comes now; enforcement (a backend check per business
-- and area) and auditing of every access in platform_audit_events come later with the agent gateway.
--
--   agent_areas               the ten areas and their backend worker names (platform catalog, service role only)
--   tenant_agents             one Usta per business (display name fixed to "Usta"), enabled = false
--   tenant_agent_workers      one worker per business and area, enabled = false; names come from agent_areas
--   tenant_superagent_grants  per business and area: released to the platform superagent? Default: only IT; IT can
--                             never be withdrawn (check constraint)
--   seed_tenant_agents()      trigger on tenants: every new business gets Usta, workers and grants
--
-- Existing businesses (Köfteman) are backfilled below. No business data is read or changed.

-- ---------------------------------------------------------------------------------------------
-- Areas (one worker each). Only the backend knows the worker names.
-- ---------------------------------------------------------------------------------------------
create table public.agent_areas (
  area text primary key check (area ~ '^[a-z][a-z_]{1,39}$'),
  worker_name text not null unique check (btrim(worker_name) <> '' and length(worker_name) <= 80),
  sort_order smallint not null unique
);
insert into public.agent_areas(area, worker_name, sort_order) values
  ('marketing', 'Marketing', 1),
  ('operations', 'Betrieb', 2),
  ('menu_pricing', 'Speisekarte & Preise', 3),
  ('purchasing', 'Einkauf', 4),
  ('accounting', 'Rechnungswesen', 5),
  ('controlling', 'Controlling', 6),
  ('customers', 'Kunden pseudonymisiert', 7),
  ('staff', 'Personal', 8),
  ('it', 'IT', 9),
  ('legal', 'Recht', 10);
alter table public.agent_areas enable row level security;
-- No policy: the worker names never reach a member or the browser.
revoke all on table public.agent_areas from public, anon, authenticated, service_role;
grant select on table public.agent_areas to service_role;

-- ---------------------------------------------------------------------------------------------
-- Usta: one per business. Outwardly only "Usta".
-- ---------------------------------------------------------------------------------------------
create table public.tenant_agents (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  display_name text not null default 'Usta' check (display_name = 'Usta'),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.tenant_agents enable row level security;
revoke all on table public.tenant_agents from public, anon, authenticated, service_role;
-- Owners and admins see their business's Usta and whether it is on; nobody switches it on through the Data API.
grant select on table public.tenant_agents to authenticated, service_role;
create policy tenant_agents_select_manager on public.tenant_agents for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Workers: one per business and area, all off. Backend only (no policy for members).
-- ---------------------------------------------------------------------------------------------
create table public.tenant_agent_workers (
  tenant_id uuid not null references public.tenant_agents(tenant_id) on delete cascade,
  area text not null references public.agent_areas(area),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, area)
);
alter table public.tenant_agent_workers enable row level security;
revoke all on table public.tenant_agent_workers from public, anon, authenticated, service_role;
grant select on table public.tenant_agent_workers to service_role;

-- ---------------------------------------------------------------------------------------------
-- What the platform superagent may see in a business. Default only IT; IT is always released.
-- ---------------------------------------------------------------------------------------------
create table public.tenant_superagent_grants (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  area text not null references public.agent_areas(area),
  granted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, area),
  constraint tenant_superagent_grants_it_always check (area <> 'it' or granted)
);
alter table public.tenant_superagent_grants enable row level security;
revoke all on table public.tenant_superagent_grants from public, anon, authenticated, service_role;
-- Owners and admins see what their business released; changing a release is a later, audited RPC (no write grant).
grant select on table public.tenant_superagent_grants to authenticated, service_role;
create policy tenant_superagent_grants_select_manager on public.tenant_superagent_grants for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Every business gets Usta, the workers and the grants: new ones by trigger, existing ones by the backfill below.
-- Idempotent, so a repeated call never duplicates or switches anything on.
-- ---------------------------------------------------------------------------------------------
create function public.ensure_tenant_agents(p_tenant_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.tenant_agents(tenant_id) values (p_tenant_id) on conflict (tenant_id) do nothing;
  insert into public.tenant_agent_workers(tenant_id, area)
  select p_tenant_id, a.area from public.agent_areas a order by a.sort_order
  on conflict (tenant_id, area) do nothing;
  insert into public.tenant_superagent_grants(tenant_id, area, granted)
  select p_tenant_id, a.area, a.area = 'it' from public.agent_areas a order by a.sort_order
  on conflict (tenant_id, area) do nothing;
end $$;
revoke all on function public.ensure_tenant_agents(uuid) from public, anon, authenticated;

create function public.seed_tenant_agents() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ensure_tenant_agents(new.id);
  return null;
end $$;
revoke all on function public.seed_tenant_agents() from public, anon, authenticated;
create trigger tenants_seed_agents after insert on public.tenants
  for each row execute function public.seed_tenant_agents();

-- Backfill: every business that exists now (Köfteman in production).
do $$ declare r record; begin
  for r in select id from public.tenants order by created_at, id loop perform public.ensure_tenant_agents(r.id); end loop;
end $$;
