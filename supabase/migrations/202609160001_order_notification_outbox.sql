create extension if not exists pg_net with schema extensions;

create table if not exists public.order_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  order_id uuid not null references public.orders(id) on delete cascade,
  event text not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text,
  attempts integer not null default 0,
  last_attempt_at timestamptz,
  dispatch_token uuid not null default gen_random_uuid()
);
create unique index if not exists order_notification_outbox_order_event_uidx on public.order_notification_outbox(order_id,event);
create unique index if not exists order_notification_outbox_dispatch_token_uidx on public.order_notification_outbox(dispatch_token);
alter table public.order_notification_outbox enable row level security;

create or replace function public.enqueue_order_status_notifications()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.status is distinct from old.status then
  if new.status='confirmed' then insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'order_confirmed') on conflict(order_id,event) do nothing;
  elsif new.status='in_preparation' and new.estimated_ready_at is not null then insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'preparation_started') on conflict(order_id,event) do nothing;
  elsif new.status='ready' then insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'order_ready') on conflict(order_id,event) do nothing;
  elsif new.status='picked_up' and new.order_type='delivery' then insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'delivery_started') on conflict(order_id,event) do nothing;
  elsif new.status='delivered' and new.order_type='delivery' then insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'delivered') on conflict(order_id,event) do nothing;
  end if;
 elsif new.status='in_preparation' and new.estimated_ready_at is not null and old.estimated_ready_at is distinct from new.estimated_ready_at then
  insert into public.order_notification_outbox(tenant_id,order_id,event) values(new.tenant_id,new.id,'preparation_started') on conflict(order_id,event) do nothing;
 end if;
 return new;
end;$$;
revoke all on function public.enqueue_order_status_notifications() from public,anon,authenticated;

drop trigger if exists trg_enqueue_order_preparation_notification on public.orders;
drop trigger if exists trg_enqueue_order_status_notifications on public.orders;
create trigger trg_enqueue_order_status_notifications after update of status,estimated_ready_at on public.orders for each row execute function public.enqueue_order_status_notifications();

create or replace function public.dispatch_order_notification_outbox()
returns trigger language plpgsql security definer set search_path=public,extensions,pg_temp as $$
begin
 perform net.http_post(url:='https://prodprojectrefplaceh.supabase.co/functions/v1/order-notifications',headers:=jsonb_build_object('Content-Type','application/json'),body:=jsonb_build_object('outbox_id',new.id,'dispatch_token',new.dispatch_token),timeout_milliseconds:=5000);
 return new;
end;$$;
revoke all on function public.dispatch_order_notification_outbox() from public,anon,authenticated;
drop trigger if exists trg_dispatch_order_notification_outbox on public.order_notification_outbox;
create trigger trg_dispatch_order_notification_outbox after insert on public.order_notification_outbox for each row execute function public.dispatch_order_notification_outbox();

create or replace function public.claim_order_notification(p_id uuid,p_dispatch_token uuid)
returns table(id uuid,order_id uuid,event text) language plpgsql security definer set search_path=public,pg_temp as $$
begin
 return query update public.order_notification_outbox o set attempts=o.attempts+1,last_attempt_at=now() where o.id=p_id and o.dispatch_token=p_dispatch_token and o.processed_at is null and (o.last_attempt_at is null or o.last_attempt_at<now()-interval '30 seconds') returning o.id,o.order_id,o.event;
end;$$;
revoke all on function public.claim_order_notification(uuid,uuid) from public,anon,authenticated;
