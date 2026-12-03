-- S-08 server and tablet race for the same receipt: when the other side takes the open slot between the check and the
-- write, exactly one job is open and nobody fails (the payment goes through; the tablet gets the server's job back).
-- Runs as supabase_admin so dblink can open a second session (role postgres is not a superuser in this image).
-- Trigger DDL and row setup commit before dblink writes, so the main session does not hold relation/row locks.
\set ON_ERROR_STOP on
set client_min_messages = notice;
create extension if not exists dblink;

-- The printer is enabled and serves both online receipt types again after S-07.
do $$ begin
 perform es.assign('kitchen');
 perform es.assign('online_fiscal');
 perform es.receipts(true);
 insert into es.ids values ('race_server', es.order('stripe')), ('race_tablet', es.order('stripe'));
 perform dblink_connect('es_race', 'dbname=postgres');
end $$;

-- The server's insert (no requester) races a tablet: the tablet's job lands first in another session.
create function es.race_tablet_first() returns trigger language plpgsql as $$
begin
  if current_setting('es.race', true) = 'tablet_first' and new.requested_by is null then
    perform set_config('es.race', '0', true);
    perform dblink_exec('es_race', format(
      $q$insert into public.print_jobs(tenant_id,printer_id,receipt_type,order_id,requested_by)
         values ('e7000000-0000-4000-8000-000000000001',%L,'online_fiscal',%L,'e7000000-0000-4000-8001-000000000002')$q$,
      new.printer_id, new.order_id));
  end if;
  return new;
end $$;
-- A tablet's insert races the server: the payment (and with it the server's job) lands first in another session.
create function es.race_server_first() returns trigger language plpgsql as $$
begin
  if current_setting('es.race', true) = 'server_first' and new.requested_by is not null then
    perform set_config('es.race', '0', true);
    perform dblink_exec('es_race', format($q$update public.orders set payment_status = 'paid' where id = %L$q$, new.order_id));
  end if;
  return new;
end $$;
create trigger es_race_tablet_first before insert on public.print_jobs for each row execute function es.race_tablet_first();
create trigger es_race_server_first before insert on public.print_jobs for each row execute function es.race_server_first();

do $$ declare o uuid := es.id('race_server'); begin
 perform set_config('es.race', 'tablet_first', true);
 update public.orders set payment_status='paid' where id=o;
 assert (select payment_status from public.orders where id=o)='paid','payment stopped by the race';
 assert (select count(*) from public.print_jobs where order_id=o and status in ('pending','leased'))=1
  and (select requested_by from public.print_jobs where order_id=o)='e7000000-0000-4000-8001-000000000002','server lost '||es.jobs(o);
 assert not exists(select 1 from public.tenant_admin_audit_events where action='print_job.enqueued' and next->>'orderId'=o::text),'audit of a lost insert';
end $$;

do $$ declare o uuid := es.id('race_tablet'); r jsonb; begin
 perform set_config('es.race', 'server_first', true);
 r := es.member('e7000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',o))::jsonb;
 assert r->>'queued'='false' and r->>'status'='pending'
  and r->'job'->>'id'=(select id::text from public.print_jobs where order_id=o and requested_by is null),'tablet lost '||coalesce(r::text,'null');
 assert (select count(*) from public.print_jobs where order_id=o)=1,'one job '||es.jobs(o);
 perform dblink_disconnect('es_race');
 raise notice 'PASS S-08 server/tablet race: one open job either way; the payment goes through, the tablet gets the server job';
end $$;

drop trigger es_race_tablet_first on public.print_jobs;
drop trigger es_race_server_first on public.print_jobs;
drop function es.race_tablet_first();
drop function es.race_server_first();
