-- DEV-016: the order-notifications Function URL is per-project configuration, not code.
-- 202609160001 hard-coded the production URL, so any fresh database (staging, CI, local) sent
-- its notification jobs to production. Each Supabase project now stores its own URL in Vault
-- under 'order_notifications_function_url'; without an https:// entry nothing is sent.
--
-- Production pre-step (before applying this migration), in the production SQL editor:
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/order-notifications',
--                              'order_notifications_function_url');
-- A database that already has orders refuses this migration unless the entry is an https:// URL
-- or exactly 'disabled', so customer e-mails cannot stop silently. To apply it on such a database
-- without dispatching (e.g. a local copy): select vault.create_secret('disabled','order_notifications_function_url');
do $guard$
begin
 if exists(select 1 from public.orders)
  and not exists(select 1 from vault.decrypted_secrets where name='order_notifications_function_url'
                  and (decrypted_secret ~ '^https://' or decrypted_secret='disabled')) then
  raise exception 'Vault secret order_notifications_function_url is missing or not an https:// URL or ''disabled''; create it before applying this migration (see the header of this file)';
 end if;
end
$guard$;

create or replace function public.dispatch_order_notification_outbox()
returns trigger language plpgsql security definer set search_path=public,extensions,pg_temp as $$
declare v_url text;
begin
 select decrypted_secret into v_url from vault.decrypted_secrets where name='order_notifications_function_url' limit 1;
 if v_url is null or v_url !~ '^https://' then return new; end if;
 perform net.http_post(url:=v_url,headers:=jsonb_build_object('Content-Type','application/json'),body:=jsonb_build_object('outbox_id',new.id,'dispatch_token',new.dispatch_token),timeout_milliseconds:=5000);
 return new;
end;$$;
revoke all on function public.dispatch_order_notification_outbox() from public,anon,authenticated;
