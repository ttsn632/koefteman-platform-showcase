-- Sign in with Google or Apple for shop customers (docs/SOCIAL_LOGIN.md).
-- Supabase Auth keeps one auth user per verified e-mail and links a Google or Apple identity to it, so a customer who
-- already has an e-mail/password account keeps the same auth user and therefore the same customer row:
-- ensure_customer_account still finds the row by auth_user_id and never by e-mail (DEV-004 F-02).
-- What changes is where the name comes from. E-mail sign-ups store `name` (and `phone`); Google sends `name` and
-- `full_name`; Apple sends at most `full_name`, and only at the first sign-in. The name is read once, when the customer
-- row is created; an existing row is returned as it is, so a name or phone the customer cleared stays cleared.
create or replace function public.ensure_customer_account(p_tenant_id uuid) returns public.customers
language plpgsql security definer set search_path=public,auth,pg_temp as $$
declare v public.customers; u auth.users;
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 select * into v from public.customers where tenant_id=p_tenant_id and auth_user_id=auth.uid();
 if v.id is not null then return v; end if;
 if not exists(select 1 from public.tenants where id=p_tenant_id and is_active) then
  raise exception 'Restaurant is not available';
 end if;
 select * into u from auth.users where id=auth.uid();
 insert into public.customers(tenant_id,auth_user_id,name,email,phone)
 values(p_tenant_id,auth.uid(),
        coalesce(nullif(btrim(u.raw_user_meta_data->>'name'),''),nullif(btrim(u.raw_user_meta_data->>'full_name'),''),''),
        u.email,coalesce(nullif(btrim(u.raw_user_meta_data->>'phone'),''),''))
 on conflict (tenant_id,auth_user_id) where auth_user_id is not null do nothing
 returning * into v;
 -- A parallel request of the same user created the row first.
 if v.id is null then
  select * into v from public.customers where tenant_id=p_tenant_id and auth_user_id=auth.uid();
 end if;
 return v;
end $$;
revoke all on function public.ensure_customer_account(uuid) from public,anon;
grant execute on function public.ensure_customer_account(uuid) to authenticated;
