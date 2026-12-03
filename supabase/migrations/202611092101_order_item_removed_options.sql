-- "ohne X" in the kitchen (captain's word 09.11.2026): a preselected option (default_selected, e.g. Tomate at the Köfte
-- Classic, Ketchup and Mayo at the Pommesbrötchen) that the customer or the counter deselected is shown on the kitchen
-- board, the kitchen ticket (PassPRNT) and the Epson kitchen print as "ohne Tomate". Display only: prices, the order
-- check and the order RPCs are unchanged.
-- * order_items.removed_options: the preselected options a line does not have, set by the server when the line is
--   written (trigger order_items_removed_options), from the option config at order time. [{"name": "Tomate"}] for a
--   single product; inside a menu each entry names its component by position ({"name": "Tomate", "component": 0}, the
--   n-th component of the line as order_items.options lists them). Null when nothing was removed, for lines without a
--   product and for every line written before this migration, so older orders render as before.
-- * A preselected option counts as removed when the line has no unit of it; in a single-choice group (max 1) another
--   option of the same group is a swap, not a removal. Only the options the dialog preselects count (the first
--   max_selections preselected options of a group, as defaultSelection does).
-- * The trigger never refuses a line: any error leaves removed_options null.
-- * claim_print_job_v1 (202610281501) hands removed_options to the Worker with the kitchen ticket's items.

alter table public.order_items add column removed_options jsonb;
comment on column public.order_items.removed_options is
  'Preselected options the line does not have ("ohne X" in the kitchen), set by the server at insert: [{name, component?}]; null when none or for older lines.';

-- The preselected options of a config (product_option_config) that are not among the chosen option ids, in config order.
create function public.removed_default_options(p_config jsonb, p_chosen text[]) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with items as (
    select x ->> 'id' id, x ->> 'groupId' group_id, x ->> 'name' name, coalesce((x ->> 'defaultSelected')::boolean, false) preselected, n
    from jsonb_array_elements(case when jsonb_typeof(p_config -> 'items') = 'array' then p_config -> 'items' else '[]'::jsonb end) with ordinality i(x, n)),
  groups as (
    select g ->> 'id' id, case when jsonb_typeof(g -> 'maxSelections') = 'number' then (g ->> 'maxSelections')::integer end max_selections
    from jsonb_array_elements(case when jsonb_typeof(p_config -> 'groups') = 'array' then p_config -> 'groups' else '[]'::jsonb end) g),
  preselected as (
    select i.*, gr.max_selections, row_number() over (partition by i.group_id order by i.n) pos
    from items i left join groups gr on gr.id = i.group_id where i.preselected)
  select jsonb_agg(jsonb_build_object('name', p.name) order by p.n)
  from preselected p
  where (p.max_selections is null or p.pos <= p.max_selections)
    and coalesce(p.name, '') <> ''
    and not (p.id = any(p_chosen))
    and not (p.max_selections = 1 and exists (select 1 from items o where o.group_id = p.group_id and o.id = any(p_chosen)))
$$;
revoke all on function public.removed_default_options(jsonb, text[]) from public, anon, authenticated;

-- The removed preselected options of an order line (product, order_items.options as stored), or null when none.
create function public.order_line_removed_options(p_tenant_id uuid, p_product_id uuid, p_options jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_options jsonb := case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end;
  v_components jsonb := '[]'::jsonb; v_result jsonb := '[]'::jsonb; v_removed jsonb; v_chosen text[]; x jsonb; v_index integer;
begin
  if p_tenant_id is null or p_product_id is null then return null; end if;
  if public.product_menu_config(p_tenant_id, p_product_id) is null then
    select coalesce(array_agg(o ->> 'id'), '{}') into v_chosen from jsonb_array_elements(v_options) o
    where jsonb_typeof(o -> 'included_cents') is distinct from 'number' and jsonb_typeof(o -> 'parent_id') is distinct from 'string';
    v_result := coalesce(public.removed_default_options(public.product_option_config(p_tenant_id, p_product_id), v_chosen), '[]'::jsonb);
  else
    -- A menu: each component (an entry with included_cents) with the options that follow it with its id as parent_id
    -- (the last component with that id, as menuComponents reads it), against its product's in-menu config.
    for x in select value from jsonb_array_elements(v_options) loop
      if jsonb_typeof(x -> 'included_cents') = 'number' then
        v_components := v_components || jsonb_build_array(jsonb_build_object('id', x ->> 'id', 'product', x ->> 'product_id', 'chosen', '[]'::jsonb));
      elsif jsonb_typeof(x -> 'parent_id') = 'string' then
        select max(n - 1) into v_index from jsonb_array_elements(v_components) with ordinality c(v, n) where v ->> 'id' = x ->> 'parent_id';
        if v_index is not null then
          v_components := jsonb_set(v_components, array[v_index::text, 'chosen'], (v_components -> v_index -> 'chosen') || jsonb_build_array(x ->> 'id'));
        end if;
      end if;
    end loop;
    for v_index in 0 .. jsonb_array_length(v_components) - 1 loop
      continue when coalesce(v_components -> v_index ->> 'product', '') !~* '^[0-9a-f-]{36}$';
      select coalesce(array_agg(value), '{}') into v_chosen from jsonb_array_elements_text(v_components -> v_index -> 'chosen');
      v_removed := public.removed_default_options(
        public.product_option_config(p_tenant_id, (v_components -> v_index ->> 'product')::uuid, true), v_chosen);
      select v_result || coalesce(jsonb_agg(r || jsonb_build_object('component', v_index)), '[]'::jsonb) into v_result
      from jsonb_array_elements(coalesce(v_removed, '[]'::jsonb)) r;
    end loop;
  end if;
  return nullif(v_result, '[]'::jsonb);
end $$;
revoke all on function public.order_line_removed_options(uuid, uuid, jsonb) from public, anon, authenticated;

-- Set by the server on every new line; never refuses the line.
create function public.order_items_removed_options() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    new.removed_options := public.order_line_removed_options(new.tenant_id, new.product_id, new.options);
  exception when others then
    new.removed_options := null;
  end;
  return new;
end $$;
revoke all on function public.order_items_removed_options() from public, anon, authenticated;
create trigger order_items_removed_options before insert on public.order_items
  for each row execute function public.order_items_removed_options();

-- ---------------------------------------------------------------------------------------------
-- The Epson kitchen ticket (202610281501): its items carry removed_options. Otherwise unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.claim_print_job_v1(p_printer_id uuid, p_lease_seconds integer default 60) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_printer public.tenant_printers%rowtype; v_job public.print_jobs%rowtype; v_context jsonb; begin
  if p_lease_seconds is null or p_lease_seconds not between 10 and 300 then raise exception 'Invalid lease' using errcode = '22023'; end if;
  select * into v_printer from public.tenant_printers where id = p_printer_id and enabled;
  if not found then return null; end if;
  update public.tenant_printers set last_seen_at = now()
  where id = v_printer.id and (last_seen_at is null or last_seen_at < now() - interval '15 seconds');

  update public.print_jobs set status = 'failed', leased_until = null, last_error_code = 'outcome_unknown',
    last_error = 'Der Drucker hat nicht gemeldet, ob gedruckt wurde. Bitte am Drucker prüfen und bei Bedarf erneut drucken.',
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'leased' and leased_until < now();
  update public.print_jobs set status = 'failed', last_error_code = 'expired',
    last_error = case when receipt_type in ('theke_fiscal','online_fiscal') and not exists (select 1 from public.order_receipts r
        where r.tenant_id = print_jobs.tenant_id and r.order_id = print_jobs.order_id and r.provider = 'hellocash' and r.kind = 'sale'
          and r.status = 'issued' and r.external_id is not null)
      then 'Der Beleg wurde nicht rechtzeitig an der Kasse gebucht und daher nicht gedruckt.'
      else 'Der Auftrag konnte 30 Minuten lang nicht gedruckt werden und ist verfallen.' end,
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'pending' and queued_at < now() - interval '30 minutes';

  select j.* into v_job from public.print_jobs j
  where j.printer_id = v_printer.id and j.status = 'pending' and j.next_attempt_at <= now()
    and (j.receipt_type not in ('theke_fiscal','online_fiscal') or exists (select 1 from public.order_receipts r
      where r.tenant_id = j.tenant_id and r.order_id = j.order_id and r.provider = 'hellocash' and r.kind = 'sale'
        and r.status = 'issued' and r.external_id is not null))
  order by j.next_attempt_at, j.queued_at
  limit 1
  for update of j skip locked;
  delete from public.print_jobs where printer_id = v_printer.id and status in ('printed','failed','cancelled') and completed_at < now() - interval '30 days';
  if v_job.id is null then return null; end if;

  update public.print_jobs set status = 'leased', attempts = attempts + 1, printjobid = 'kp' || encode(extensions.gen_random_bytes(10), 'hex'),
    leased_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = v_job.id returning * into v_job;
  if v_job.receipt_type = 'test' then
    v_context := jsonb_build_object('tenantName', (select name from public.tenants where id = v_job.tenant_id), 'printerLabel', v_printer.label);
  elsif v_job.receipt_type = 'kitchen' then
    select jsonb_build_object('order', jsonb_build_object('order_number', o.order_number, 'order_type', o.order_type, 'channel', o.channel,
        'payment_method', o.payment_method, 'notes', o.notes, 'created_at', o.created_at),
      'items', coalesce((select jsonb_agg(jsonb_build_object('product_name', i.product_name, 'quantity', i.quantity,
          'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end, 'preparation_note', i.preparation_note,
          'loyalty_reward', (select jsonb_build_object('card_name', r.card_name) from public.loyalty_stamp_redemptions r where r.order_item_id = i.id limit 1),
          'removed_options', i.removed_options)
        order by i.created_at, i.id) from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id), '[]'::jsonb))
    into v_context from public.orders o where o.id = v_job.order_id;
  else
    select jsonb_build_object('provider', r.provider, 'saleExternalId', r.external_id) into v_context from public.order_receipts r
    where r.tenant_id = v_job.tenant_id and r.order_id = v_job.order_id and r.provider = 'hellocash' and r.kind = 'sale';
  end if;
  return jsonb_build_object('id', v_job.id, 'tenantId', v_job.tenant_id, 'receiptType', v_job.receipt_type, 'orderId', v_job.order_id,
    'attempts', v_job.attempts, 'maxAttempts', v_job.max_attempts, 'printjobid', v_job.printjobid, 'paperWidthMm', v_printer.paper_width_mm,
    'context', coalesce(v_context, '{}'::jsonb));
end $$;
revoke all on function public.claim_print_job_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_print_job_v1(uuid, integer) to service_role;
