-- D1: "Bestellung eingegangen" e-mails, outbox retries and the guest payment-return status.
-- Prepared migration ONLY. Never apply to production without review.
-- Events: order_placed (cash order created) and order_paid (online order pending -> paid).
-- Both use the existing outbox; unique (order_id,event) keeps each one to a single mail.
-- Retries: the order-notifications function records each result with a backoff; a sweeper
-- (ordering Worker cron) re-dispatches due rows until max attempts, then marks them failed.

alter table public.order_notification_outbox
  add column next_attempt_at timestamptz,
  add column failed_at timestamptz,
  add column dispatch_count integer not null default 0;
comment on column public.order_notification_outbox.next_attempt_at is
  'Earliest time the sweeper may dispatch this row again (backoff after a failed attempt, or a dispatch lease).';
comment on column public.order_notification_outbox.failed_at is
  'Set when the row will not be retried automatically (max attempts or permanent error). Visible in admin.';
comment on column public.order_notification_outbox.dispatch_count is
  'Sweeper dispatches. Caps retries when the function is unreachable and never claims the row.';
create index order_notification_outbox_due_idx on public.order_notification_outbox(coalesce(next_attempt_at,created_at))
  where processed_at is null and failed_at is null;
create index order_notification_outbox_tenant_created_idx on public.order_notification_outbox(tenant_id,created_at desc);

-- Rows still unprocessed before D1 are old: retrying them now could send a stale mail (e.g.
-- "wird zubereitet" for an order delivered long ago). Mark them failed so they show up in admin
-- and are only sent again when staff resend them on purpose.
update public.order_notification_outbox set failed_at=now(),last_error='legacy_unprocessed',next_attempt_at=null
 where processed_at is null;

-- Sweeper heartbeat: one row, written only by claim_due_order_notifications_v1 (service role).
-- Tells admin whether automatic sending is actually running.
create table public.order_notification_sweeper_status (
  id boolean primary key default true check (id),
  last_run_at timestamptz not null
);
alter table public.order_notification_sweeper_status enable row level security;
revoke all on public.order_notification_sweeper_status from public,anon,authenticated;

-- Retry policy in one place: 6 delivery attempts, backoff 2,4,8,16,32 minutes (cap 1 hour).
create function public.order_notification_max_attempts() returns integer
language sql immutable set search_path=public,pg_temp as $$ select 6 $$;
create function public.order_notification_retry_delay(p_attempts integer) returns interval
language sql immutable set search_path=public,pg_temp as $$
 select least(interval '2 minutes'*power(2,greatest(coalesce(p_attempts,1),1)-1),interval '1 hour') $$;
revoke all on function public.order_notification_max_attempts() from public,anon,authenticated;
revoke all on function public.order_notification_retry_delay(integer) from public,anon,authenticated;

create function public.enqueue_order_received_notification()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if tg_op='INSERT' then
  if new.payment_method='cash' and new.status<>'cancelled' then
   insert into public.order_notification_outbox(tenant_id,order_id,event)
   values(new.tenant_id,new.id,'order_placed') on conflict(order_id,event) do nothing;
  end if;
 -- failed -> paid is a late confirmation (DEV-002 DB-10): the restaurant decides, the customer is not told yet.
 elsif new.payment_method in ('stripe','paypal') and new.payment_status='paid'
   and old.payment_status in ('pending','authorized') and new.status<>'cancelled' then
  insert into public.order_notification_outbox(tenant_id,order_id,event)
  values(new.tenant_id,new.id,'order_paid') on conflict(order_id,event) do nothing;
 end if;
 return new;
end $$;
revoke all on function public.enqueue_order_received_notification() from public,anon,authenticated;
create trigger trg_enqueue_order_received_notification
 after insert or update of payment_status on public.orders
 for each row execute function public.enqueue_order_received_notification();

-- Same contract as before; a row marked failed can no longer be claimed.
create or replace function public.claim_order_notification(p_id uuid,p_dispatch_token uuid)
returns table(id uuid,order_id uuid,event text) language plpgsql security definer set search_path=public,pg_temp as $$
begin
 return query update public.order_notification_outbox o set attempts=o.attempts+1,last_attempt_at=now()
 where o.id=p_id and o.dispatch_token=p_dispatch_token and o.processed_at is null and o.failed_at is null
   and (o.last_attempt_at is null or o.last_attempt_at<now()-interval '30 seconds')
 returning o.id,o.order_id,o.event;
end $$;
revoke all on function public.claim_order_notification(uuid,uuid) from public,anon,authenticated;

-- Outcome of one claimed attempt, written by the function:
-- sent / skipped are final; retry backs off until max attempts; failed is permanent.
create function public.record_order_notification_result_v1(
 p_id uuid,p_dispatch_token uuid,p_outcome text,p_detail text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.order_notification_outbox%rowtype; v_detail text := left(nullif(p_detail,''),200); begin
 if p_outcome is null or p_outcome not in ('sent','skipped','retry','failed') then return false; end if;
 select * into v from public.order_notification_outbox
 where id=p_id and dispatch_token=p_dispatch_token and processed_at is null for update;
 if not found then return false; end if;
 if p_outcome='sent' then
  update public.order_notification_outbox set processed_at=now(),last_error=null,next_attempt_at=null,failed_at=null where id=v.id;
 elsif p_outcome='skipped' then
  update public.order_notification_outbox set processed_at=now(),last_error=coalesce(v_detail,'skipped'),next_attempt_at=null where id=v.id;
 elsif p_outcome='failed' or v.attempts>=public.order_notification_max_attempts() then
  update public.order_notification_outbox set last_error=coalesce(v_detail,'failed'),failed_at=now(),next_attempt_at=null where id=v.id;
 else
  update public.order_notification_outbox set last_error=coalesce(v_detail,'retry'),
   next_attempt_at=now()+public.order_notification_retry_delay(v.attempts) where id=v.id;
 end if;
 return true;
end $$;
revoke all on function public.record_order_notification_result_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.record_order_notification_result_v1(uuid,uuid,text,text) to service_role;

-- Sweeper: returns due rows to re-dispatch and leases them so parallel runs stay disjoint.
-- A row is due 2 minutes after creation (the insert trigger dispatches first), once its backoff
-- has passed and no attempt is in flight. Rows whose attempts or dispatches are exhausted are
-- marked failed instead, so they show up in admin rather than being retried forever.
create function public.claim_due_order_notifications_v1(p_limit integer)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_limit integer := least(greatest(coalesce(p_limit,20),1),100);
 v_max integer := public.order_notification_max_attempts(); v_result jsonb; begin
 insert into public.order_notification_sweeper_status(id,last_run_at) values(true,now())
 on conflict (id) do update set last_run_at=excluded.last_run_at;
 update public.order_notification_outbox
 set failed_at=now(),next_attempt_at=null,
     last_error=coalesce(last_error,case when attempts>=v_max then 'max_attempts' else 'dispatch_unreachable' end)
 where processed_at is null and failed_at is null
   and (attempts>=v_max or dispatch_count>=v_max*2)
   and (last_attempt_at is null or last_attempt_at<=now()-interval '2 minutes')
   and coalesce(next_attempt_at,created_at)<=now();
 with picked as (
  select o.id from public.order_notification_outbox o
  where o.processed_at is null and o.failed_at is null
    and o.created_at<=now()-interval '2 minutes'
    and coalesce(o.next_attempt_at,o.created_at)<=now()
    and (o.last_attempt_at is null or o.last_attempt_at<=now()-interval '2 minutes')
  order by coalesce(o.next_attempt_at,o.created_at)
  limit v_limit
  for update skip locked
 ), leased as (
  update public.order_notification_outbox o
  set dispatch_count=o.dispatch_count+1,
      next_attempt_at=now()+public.order_notification_retry_delay(o.dispatch_count+1)
  from picked where o.id=picked.id
  returning o.id,o.dispatch_token,o.created_at
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'dispatchToken',l.dispatch_token) order by l.created_at),'[]'::jsonb)
 into v_result from leased l;
 return v_result;
end $$;
revoke all on function public.claim_due_order_notifications_v1(integer) from public,anon,authenticated;
grant execute on function public.claim_due_order_notifications_v1(integer) to service_role;

-- Payment return page: the guest proves the order with the DEV-002 checkout token (kept in the
-- tab's sessionStorage, never in a URL). Readable for 24 hours after checkout, even after the
-- 15-minute claim window. Returns order state and line items only: no customer contact data,
-- no provider references, no token material.
create function public.get_public_order_confirmation_v1(p_order_id uuid,p_tenant_id uuid,p_token text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; v_currency text; v_items jsonb; begin
 if p_order_id is null or p_tenant_id is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
 if not exists(select 1 from public.checkout_capabilities c
   where c.order_id=p_order_id and c.tenant_id=p_tenant_id
     and c.token_hash=extensions.digest(p_token,'sha256') and c.created_at>now()-interval '24 hours') then
  return null;
 end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id;
 if not found then return null; end if;
 select currency into v_currency from public.tenants where id=o.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('orderNumber',upper(left(replace(o.id::text,'-',''),8)),'orderName',o.friendly_name,
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items);
end $$;
revoke all on function public.get_public_order_confirmation_v1(uuid,uuid,text) from public;
grant execute on function public.get_public_order_confirmation_v1(uuid,uuid,text) to anon,authenticated;
