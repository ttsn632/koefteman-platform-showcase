create table public.tenant_integrations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null check (provider in ('stripe','paypal','hellocash')),
  status text not null default 'not_connected' check (status in ('not_connected','pending','connected','error','disabled')),
  external_account_id text,
  configuration jsonb not null default '{}'::jsonb,
  connected_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, provider)
);
create index tenant_integrations_tenant_id_idx on public.tenant_integrations(tenant_id);
alter table public.tenant_integrations enable row level security;
create policy "Tenant members read integrations" on public.tenant_integrations for select to authenticated using (public.is_tenant_member(tenant_id));
create policy "Tenant members manage integrations" on public.tenant_integrations for all to authenticated using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
revoke all on table public.tenant_integrations from anon;
grant select, insert, update, delete on table public.tenant_integrations to authenticated;
comment on column public.tenant_integrations.configuration is 'Non-secret provider configuration only. API keys, client secrets and webhook secrets must remain server-side.';
