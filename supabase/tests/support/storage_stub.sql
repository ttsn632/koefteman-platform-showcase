-- The two Supabase Storage tables the migrations reference (bucket and policies of 202610201201_tenant_logo.sql),
-- for SQL suites that run on a bare supabase/postgres container without the Storage API. In a Supabase project the
-- Storage API creates the storage schema; columns and grants here are copied from storage-api v1.82.1. Suites that
-- test Storage itself (supabase/tests/tenant_logo) run the real Storage API instead of this stub.
-- Run as supabase_admin: as in a Supabase project the tables belong to supabase_storage_admin, and postgres (which
-- applies the migrations) may add policies to them through supautils.
create table if not exists storage.buckets (
  id text primary key,
  name text not null unique,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  public boolean default false,
  avif_autodetection boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  owner_id text
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  metadata jsonb,
  path_tokens text[] generated always as (string_to_array(name, '/')) stored,
  version text,
  owner_id text,
  user_metadata jsonb
);
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
alter table storage.buckets owner to supabase_storage_admin;
alter table storage.objects owner to supabase_storage_admin;
grant usage on schema storage to postgres, anon, authenticated, service_role;
grant all on storage.buckets, storage.objects to postgres, service_role;
grant select, insert, update, delete on storage.buckets, storage.objects to anon, authenticated;
