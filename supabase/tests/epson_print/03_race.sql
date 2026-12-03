-- E-14 open-slot race: when another session takes the unique open slot between the pre-check and the write,
-- enqueue_print_job_v1 / retry_print_job_v1 return that job with queued false (not SQLSTATE 23505).
-- Runs as supabase_admin so dblink can open a second session (role postgres is not a superuser in this image).
-- Trigger DDL and row setup commit before dblink writes, so the main session does not hold relation/row locks.
create extension if not exists dblink;

create table ep.race_ids(name text primary key, id uuid not null);

create function ep.race_open_order() returns trigger language plpgsql as $$
begin
  if current_setting('ep.race_open_order', true) = '1' then
    perform dblink_exec('ep_race', format(
      $q$insert into public.print_jobs(tenant_id,printer_id,receipt_type,order_id,status)
         values ('e5000000-0000-4000-8000-000000000001',%L,'kitchen',%L,'pending')$q$,
      new.printer_id, new.order_id));
    perform set_config('ep.race_open_order', '0', true);
  end if;
  return new;
end;
$$;

create function ep.race_open_test() returns trigger language plpgsql as $$
begin
  if current_setting('ep.race_open_test', true) = '1' then
    perform dblink_exec('ep_race', format(
      $q$insert into public.print_jobs(tenant_id,printer_id,receipt_type,status)
         values ('e5000000-0000-4000-8000-000000000001',%L,'test','pending')$q$,
      new.printer_id));
    perform set_config('ep.race_open_test', '0', true);
  end if;
  return new;
end;
$$;

create function ep.race_retry_open() returns trigger language plpgsql as $$
begin
  if current_setting('ep.race_retry_open', true) = '1' and new.status = 'pending' and old.status in ('failed','cancelled') then
    perform dblink_exec('ep_race', format(
      $q$update public.print_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), printjobid = null,
           leased_until = null, last_error_code = null, last_error = null, completed_at = null, printed_at = null,
           queued_at = now(), updated_at = now() where id = %L$q$,
      (select id from ep.race_ids where name = 'winner')));
    perform set_config('ep.race_retry_open', '0', true);
  end if;
  return new;
end;
$$;

do $$
declare v_printer uuid := (select id from ep.printer);
begin
  update public.print_jobs set status = 'cancelled', last_error_code = 'cancelled_by_user', last_error = 'Verworfen.',
    completed_at = now(), updated_at = now()
  where printer_id = v_printer and status in ('pending','leased');
  perform ep.member('e5000000-0000-4000-8001-000000000001',
    format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,''admin_ui'')::text', v_printer));
  perform dblink_connect('ep_race', 'dbname=postgres');
end $$;

create trigger ep_race_open_order before insert on public.print_jobs
  for each row when (new.receipt_type = 'kitchen' and new.order_id is not null)
  execute function ep.race_open_order();

do $$
declare r jsonb; begin
  perform set_config('ep.race_open_order', '1', true);
  r := ep.member('e5000000-0000-4000-8001-000000000001',
    format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,null,''admin_ui'')::text', ep.id('online')))::jsonb;
  assert r->>'queued' = 'false' and r->>'status' = 'pending' and (r->'job'->>'id') is not null,
    'enqueue order race '||coalesce(r::text, 'null');
  assert (select count(*) from public.print_jobs where receipt_type = 'kitchen' and order_id = ep.id('online')
    and status in ('pending','leased')) = 1, 'one open kitchen after enqueue order race';
end $$;

drop trigger ep_race_open_order on public.print_jobs;

create trigger ep_race_open_test before insert on public.print_jobs
  for each row when (new.receipt_type = 'test') execute function ep.race_open_test();

do $$
declare
  r jsonb;
  v_printer uuid := (select id from ep.printer);
begin
  perform set_config('ep.race_open_test', '1', true);
  r := ep.member('e5000000-0000-4000-8001-000000000001',
    format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'',null,%L,''admin_ui'')::text', v_printer))::jsonb;
  assert r->>'queued' = 'false' and r->>'status' = 'pending' and r->'job'->>'receiptType' = 'test',
    'enqueue test race '||coalesce(r::text, 'null');
  assert (select count(*) from public.print_jobs where printer_id = v_printer and receipt_type = 'test'
    and status in ('pending','leased')) = 1, 'one open test after enqueue test race';
end $$;

drop trigger ep_race_open_test on public.print_jobs;

do $$
declare
  v_printer uuid := (select id from ep.printer);
  v_winner uuid;
  v_loser uuid;
begin
  update public.print_jobs set status = 'failed', last_error_code = 'EPTR_REC_EMPTY', last_error = 'Papier leer.',
    completed_at = now(), updated_at = now(), printjobid = null, leased_until = null
  where printer_id = v_printer and status in ('pending','leased');
  insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, status, last_error_code, completed_at)
  values ('e5000000-0000-4000-8000-000000000001', v_printer, 'kitchen', ep.id('online'), 'failed', 'EPTR_REC_EMPTY', now())
  returning id into v_loser;
  select id into v_winner from public.print_jobs
   where receipt_type = 'kitchen' and order_id = ep.id('online') and status = 'failed' and id <> v_loser
   order by created_at asc limit 1;
  insert into ep.race_ids values ('winner', v_winner), ('loser', v_loser);
end $$;

create trigger ep_race_retry_open before update on public.print_jobs
  for each row execute function ep.race_retry_open();

do $$
declare r jsonb; v_winner uuid; v_loser uuid; begin
  select id into v_winner from ep.race_ids where name = 'winner';
  select id into v_loser from ep.race_ids where name = 'loser';
  perform set_config('ep.race_retry_open', '1', true);
  r := ep.member('e5000000-0000-4000-8001-000000000001',
    format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text', v_loser))::jsonb;
  assert r->>'queued' = 'false' and r->'job'->>'id' = v_winner::text,
    'retry race '||coalesce(r::text, 'null');
  assert (select status from public.print_jobs where id = v_loser) = 'failed', 'loser stays failed after retry race';
  assert (select status from public.print_jobs where id = v_winner) = 'pending', 'winner pending after retry race';
  perform dblink_disconnect('ep_race');
  raise notice 'PASS E-14 open-slot race: enqueue (order and test) and retry return the open job with queued false, not 23505';
end $$;

drop trigger ep_race_retry_open on public.print_jobs;
drop function ep.race_open_order();
drop function ep.race_open_test();
drop function ep.race_retry_open();
drop table ep.race_ids;
