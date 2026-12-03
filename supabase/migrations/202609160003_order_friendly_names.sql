alter table public.orders add column if not exists friendly_name text;

create unique index if not exists orders_tenant_friendly_name_uidx
  on public.orders(tenant_id, friendly_name)
  where friendly_name is not null;

create or replace function public.order_friendly_name(p_id uuid)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  words text[] := array[
    'Sonnenschein','Frühlingsgefühl','Glücksmoment','Lieblingsmoment',
    'GuteLaune','Herzenssache','Freudentag','Goldstück',
    'Wohlfühlmoment','Feierabend','Genussmoment','Lieblingstag',
    'KleineFreude','Sommerlaune','Glückstag','Vorfreude'
  ];
  idx integer;
begin
  idx := (get_byte(uuid_send(p_id), 0)::integer % array_length(words,1)) + 1;
  return words[idx] || '-' || upper(substr(replace(p_id::text,'-',''),1,8));
end;
$$;

update public.orders
set friendly_name = public.order_friendly_name(id)
where friendly_name is null;

create or replace function public.set_order_friendly_name()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.friendly_name is null or btrim(new.friendly_name) = '' then
    new.friendly_name := public.order_friendly_name(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_set_friendly_name on public.orders;
create trigger orders_set_friendly_name
before insert on public.orders
for each row execute function public.set_order_friendly_name();

alter table public.orders alter column friendly_name set not null;
