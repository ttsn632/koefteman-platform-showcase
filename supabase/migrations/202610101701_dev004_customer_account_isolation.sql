-- DEV-004 F-02 / F-04: a customer account stays bound to the user who created it.
-- F-02: ensure_customer_account adopted the newest customer row with a matching e-mail, even one owned by
-- another user, and handed over its orders and addresses. It now returns the caller's own row for the
-- tenant or creates one; it never links by e-mail.
-- F-04: customers_self_update let a customer move its profile into another tenant and set referral
-- fields. Customers keep editing their profile; tenant, owner and referral fields stay with the restaurant.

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
 values(p_tenant_id,auth.uid(),coalesce(u.raw_user_meta_data->>'name',''),u.email,coalesce(u.raw_user_meta_data->>'phone',''))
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

-- Members of the tenant (both the current and, when it changes, the new one) may still manage these
-- fields through their policies. Security-definer RPCs run as the function owner and are not affected.
create function public.guard_customer_self_update() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if current_user in ('anon','authenticated')
    and (new.tenant_id,new.auth_user_id,new.referral_code,new.referred_by_customer_id)
        is distinct from (old.tenant_id,old.auth_user_id,old.referral_code,old.referred_by_customer_id)
    and not (public.is_tenant_member(old.tenant_id) and public.is_tenant_member(new.tenant_id)) then
  raise exception 'customer tenant, owner and referral fields are managed by the restaurant' using errcode='42501';
 end if;
 return new;
end $$;
revoke all on function public.guard_customer_self_update() from public,anon,authenticated;
create trigger customers_self_update_guard
 before update on public.customers
 for each row execute function public.guard_customer_self_update();
