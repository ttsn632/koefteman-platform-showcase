create table public.tenant_email_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  primary_email text,
  email_domain text,
  domain_status text not null default 'not_configured' check (domain_status in ('not_configured','pending','verified','error')),
  contact_local_part text not null default 'info',
  orders_local_part text not null default 'bestellung',
  billing_local_part text not null default 'rechnung',
  reply_to_email text,
  provider_domain_id text,
  last_error text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (contact_local_part <> ''),
  check (orders_local_part <> ''),
  check (billing_local_part <> '')
);
alter table public.tenant_email_settings enable row level security;
create policy "Tenant members read email settings" on public.tenant_email_settings for select to authenticated using (public.is_tenant_member(tenant_id));
create policy "Tenant members manage email settings" on public.tenant_email_settings for all to authenticated using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
revoke all on table public.tenant_email_settings from anon;
grant select, insert, update, delete on table public.tenant_email_settings to authenticated;
comment on column public.tenant_email_settings.provider_domain_id is 'Non-secret platform mail-provider domain identifier. Provider API keys remain server-side.';
