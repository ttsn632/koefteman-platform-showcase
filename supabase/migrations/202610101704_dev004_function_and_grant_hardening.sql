-- DEV-004 F-08 / F-09: defense in depth for function lookup and table grants.
-- Without pg_temp in search_path Postgres searches the session's temporary schema first, so a temp table
-- named like a public table would shadow it inside these SECURITY DEFINER functions. pg_temp goes last;
-- set_updated_at gets a fixed path as well. The order-acceptance helpers (D3) are covered too.
alter function public.is_tenant_member(uuid) set search_path=public,pg_temp;
alter function public.tenant_is_open(uuid,timestamptz) set search_path=public,pg_temp;
alter function public.record_order_usage_event() set search_path=public,pg_temp;
alter function public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb) set search_path=public,pg_temp;
alter function public.set_updated_at() set search_path=public,pg_temp;
alter function public.tenant_hours_open_at(uuid,timestamptz) set search_path=public,pg_temp;
alter function public.tenant_next_order_acceptance_at(uuid,timestamptz) set search_path=public,pg_temp;
alter function public.tenant_closed_today_until(uuid,timestamptz) set search_path=public,pg_temp;
alter function public.get_order_acceptance_status_v1(uuid,timestamptz) set search_path=public,pg_temp;

-- API roles never need TRUNCATE (not subject to RLS), TRIGGER or REFERENCES. The notification outbox has no
-- policies and is written by triggers and the service role only.
do $$ declare t regclass; begin
 for t in select c.oid::regclass from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') loop
  execute format('revoke truncate, trigger, references on %s from anon, authenticated',t);
 end loop;
end $$;
revoke all on public.order_notification_outbox from anon, authenticated;
alter default privileges for role postgres in schema public revoke truncate, trigger, references on tables from anon, authenticated;
