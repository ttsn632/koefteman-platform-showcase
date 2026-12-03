-- Usta-Ausbau, Stufe 4: Angebote/Rabatte, Treueprogramm und Liefergebiet im Chat (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md).
-- Owner's words of 02.12.2026: "was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen
-- etc. auch eigentlich alles". Usta reads and proposes; the owner or an admin confirms a card, which runs the existing,
-- validated and audited RPC (save_promotion_v1, set_promotion_active_v1, delete_promotion_v1, save_loyalty_card_v1,
-- save_loyalty_settings_v1, save_delivery_settings_v1) under their own login with source 'ai'. This migration switches
-- nothing on: the areas promotions, loyalty and delivery exist since 202611031801 (Schritt 0), every restaurant has
-- them OFF, switching stays set_usta_area_v1 on the owner's word.
--
-- * Gates (the Worker, under the caller's JWT): usta_promotions_access_v1, usta_loyalty_access_v1,
--   usta_delivery_access_v1 (as usta_belege_access_v1: {enabled, role, released, access}).
-- * Reads (under the caller's JWT, usta_area_role 'read'; read-only, no customer, no order, no person):
--   usta_promotions_read_v1: the offers as get_promotions_v1 shows them (fields, uses, discount, codes with their uses),
--     plus redemptions of the last 30 days and whether an offer belongs to the referral programme; the catalogue names.
--   usta_loyalty_read_v1: the stamp cards as get_loyalty_cards_v1 shows them plus counts only (customer accounts
--     collecting, open stamps, rewards ready, redeemed in 30 days), the plan values WITHOUT the terms text (a legal
--     text: only whether one is set), the cost report of the last 30 days; the catalogue names.
--   usta_delivery_read_v1: delivery on/off, the zones (name, fee, minimum, active, postal codes) and the wait times.
-- * Card writes (security definer wrappers; each checks 'propose' in its area with usta_area_role, then that what the
--   card showed as "Vorher" is still the stored state (else 'stale', nothing written), then calls the existing RPC with
--   source 'ai', which validates, checks owner/admin of an active restaurant and audits as before):
--   usta_save_promotion_v1 (create or change; a new coupon with its first code in the same transaction),
--   usta_set_promotion_active_v1 (pause, resume), usta_delete_promotion_v1 (OWNER ONLY, hint owner_only; an offer with
--   redemptions stays: promotion in use), usta_save_loyalty_card_v1 (create, change, pause; cards are never deleted),
--   usta_save_loyalty_settings_v1 (plan values only; the terms text is kept as stored: legal texts only by hand),
--   usta_save_delivery_settings_v1 (on/off, zones, fees, minimums, postal codes; removing a zone is OWNER ONLY),
--   usta_set_wait_times_v1 (pickup and delivery minutes, audited shop.wait_times_updated).
--   An offer of the referral programme is never changed from the chat (hint referral). No wrapper touches a customer,
--   a stamp or a credit: there is no RPC for a customer's points, and none is added.
-- * ai_usage_events and record_ai_usage_v1 accept 'agent.promotions', 'agent.loyalty' and 'agent.delivery' (and keep
--   every earlier feature, among them 'agent.hours', 'agent.stats' of Stufe 2 and 'agent.staff', 'agent.haccp' of
--   Stufe 3). Release order is required: Stufe 2 (202612022301) -> Stufe 3 (202612030101_usta_staff_haccp.sql) ->
--   this one. Stufe 2 and 3 are merged and applied first; this branch is rebased onto them before this migration is
--   applied, and it must run after 202612030101 (which recreates the constraint and the function without the Stufe 4
--   features).
-- No table is created (docs/DATA_API_GRANTS.md); every new function has explicit grants.

-- ---------------------------------------------------------------------------------------------
-- The caller's gates (Worker: status and chat)
-- ---------------------------------------------------------------------------------------------
create function public.usta_promotions_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'promotions', auth.uid()) as v) s $$;
revoke all on function public.usta_promotions_access_v1(uuid) from public, anon;
grant execute on function public.usta_promotions_access_v1(uuid) to authenticated;
comment on function public.usta_promotions_access_v1(uuid) is
  'Usta in Angebote/Rabatte: whether it is on for the caller (Usta on, area promotions on, role released). Read-only.';

create function public.usta_loyalty_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'loyalty', auth.uid()) as v) s $$;
revoke all on function public.usta_loyalty_access_v1(uuid) from public, anon;
grant execute on function public.usta_loyalty_access_v1(uuid) to authenticated;
comment on function public.usta_loyalty_access_v1(uuid) is
  'Usta in Treueprogramm: whether it is on for the caller (Usta on, area loyalty on, role released). Read-only.';

create function public.usta_delivery_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'delivery', auth.uid()) as v) s $$;
revoke all on function public.usta_delivery_access_v1(uuid) from public, anon;
grant execute on function public.usta_delivery_access_v1(uuid) to authenticated;
comment on function public.usta_delivery_access_v1(uuid) is
  'Usta in Liefergebiet: whether it is on for the caller (Usta on, area delivery on, role released). Read-only.';

-- ---------------------------------------------------------------------------------------------
-- Shared helpers (internal)
-- ---------------------------------------------------------------------------------------------
-- The catalogue names an offer or a stamp card refers to (products with category and price, whether archived;
-- categories with their parent), so the Worker can show names instead of ids and resolve the model's references.
create function public.usta_catalog_names(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'categoryId', p.category_id,
        'priceCents', p.price_cents, 'archived', p.archived_at is not null) order by lower(p.name), p.id)
      from (select * from public.products where tenant_id = p_tenant_id order by archived_at nulls first, sort_order, name limit 1000) p), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'parentId', c.parent_id) order by lower(c.name), c.id)
      from (select * from public.categories where tenant_id = p_tenant_id order by sort_order, name limit 300) c), '[]'::jsonb)) $$;
revoke all on function public.usta_catalog_names(uuid) from public, anon, authenticated;

-- Whether an offer belongs to the referral programme (a reward or welcome offer): Usta never changes such an offer.
create function public.usta_promotion_is_referral(p_tenant_id uuid, p_promotion_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.referral_settings s where s.tenant_id = p_tenant_id
      and p_promotion_id in (s.referrer_promotion_id, s.invitee_promotion_id, s.member_promotion_id))
    or exists (select 1 from public.referral_reward_grants g where g.tenant_id = p_tenant_id and g.promotion_id = p_promotion_id)
    or exists (select 1 from public.referral_member_offers m where m.tenant_id = p_tenant_id and m.promotion_id = p_promotion_id) $$;
revoke all on function public.usta_promotion_is_referral(uuid, uuid) from public, anon, authenticated;

create function public.usta_raise_stale() returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Changed meanwhile; nothing was written' using errcode = '40001', hint = 'stale';
end $$;
revoke all on function public.usta_raise_stale() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Angebote/Rabatte
-- ---------------------------------------------------------------------------------------------
-- The offers as get_promotions_v1 shows them, with the redemptions of the last 30 days (counted as the limits count:
-- order neither cancelled nor refunded, payment not failed) and whether the referral programme uses the offer; and the
-- catalogue names. Never an order, a customer or a redemption row.
create function public.usta_promotions_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'promotions', 'read');
  v := public.get_promotions_v1(p_tenant_id);
  return jsonb_build_object('serverTime', now(),
    'timeZone', (select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') from public.tenants t where t.id = p_tenant_id),
    'promotions', coalesce((select jsonb_agg(p || jsonb_build_object(
        'referral', public.usta_promotion_is_referral(p_tenant_id, (p->>'id')::uuid),
        'uses30', (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = (p->>'id')::uuid and r.created_at >= now() - interval '30 days'
            and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
        order by ord)
      from jsonb_array_elements(v->'promotions') with ordinality x(p, ord)), '[]'::jsonb),
    'catalog', public.usta_catalog_names(p_tenant_id));
end $$;
revoke all on function public.usta_promotions_read_v1(uuid) from public, anon;
grant execute on function public.usta_promotions_read_v1(uuid) to authenticated;
comment on function public.usta_promotions_read_v1(uuid) is
  'Usta in Angebote/Rabatte: the offers with usage sums and the catalogue names. Read-only; no order, no customer.';

-- Create (p_promotion without id) or change (with id) an offer from Usta's card. p_expected: promotion_snapshot of the
-- offer as the card showed it (null for a new one); a different stored state is refused as stale. p_code: the first
-- code of a new coupon (required then, refused otherwise); it is saved in the same transaction, so a taken code leaves
-- no offer behind. Validation, role and audit: save_promotion_v1 / save_coupon_code_v1 with source 'ai'.
create function public.usta_save_promotion_v1(p_tenant_id uuid, p_promotion jsonb, p_expected jsonb default null, p_code text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_saved jsonb; v_new uuid; begin
  perform public.usta_area_role(p_tenant_id, 'promotions', 'propose');
  if p_promotion is null or jsonb_typeof(p_promotion) <> 'object' then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  begin
    v_id := (p_promotion->>'id')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid promotion' using errcode = '22023';
  end;
  if v_id is not null then
    perform 1 from public.promotions where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
    if public.usta_promotion_is_referral(p_tenant_id, v_id) then
      raise exception 'Offers of the referral programme are changed under Marketing, Empfehlungen' using errcode = '42501', hint = 'referral';
    end if;
    if p_expected is null or public.promotion_snapshot(v_id) is distinct from p_expected then perform public.usta_raise_stale(); end if;
    if p_code is not null then raise exception 'invalid coupon code' using errcode = '22023', hint = 'code_only_new'; end if;
  else
    if p_expected is not null then raise exception 'invalid promotion' using errcode = '22023'; end if;
    if (p_promotion->>'trigger') = 'coupon' and nullif(btrim(coalesce(p_code, '')), '') is null then
      raise exception 'invalid coupon code' using errcode = '22023', hint = 'code_needed';
    end if;
    if (p_promotion->>'trigger') is distinct from 'coupon' and p_code is not null then
      raise exception 'invalid coupon code' using errcode = '22023', hint = 'code_only_coupon';
    end if;
  end if;
  v_saved := public.save_promotion_v1(p_tenant_id, p_promotion, 'ai');
  v_new := (v_saved->>'savedId')::uuid;
  if v_id is null and p_code is not null then
    perform public.save_coupon_code_v1(p_tenant_id, jsonb_build_object('id', null, 'promotionId', v_new, 'code', p_code,
      'maxUses', null, 'isActive', true), 'ai');
  end if;
  return jsonb_build_object('savedId', v_new, 'created', v_id is null, 'promotion', public.promotion_snapshot(v_new));
end $$;
revoke all on function public.usta_save_promotion_v1(uuid, jsonb, jsonb, text) from public, anon;
grant execute on function public.usta_save_promotion_v1(uuid, jsonb, jsonb, text) to authenticated;
comment on function public.usta_save_promotion_v1(uuid, jsonb, jsonb, text) is
  'Usta card: create or change an offer (save_promotion_v1 with source ai), refused as stale when it changed since the card was shown.';

-- Pause or resume an offer from Usta's card (set_promotion_active_v1 with source 'ai'), refused as stale when the
-- offer changed since the card was shown.
create function public.usta_set_promotion_active_v1(p_tenant_id uuid, p_promotion_id uuid, p_active boolean, p_expected jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.usta_area_role(p_tenant_id, 'promotions', 'propose');
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if public.usta_promotion_is_referral(p_tenant_id, p_promotion_id) then
    raise exception 'Offers of the referral programme are changed under Marketing, Empfehlungen' using errcode = '42501', hint = 'referral';
  end if;
  if p_expected is null or public.promotion_snapshot(p_promotion_id) is distinct from p_expected then perform public.usta_raise_stale(); end if;
  perform public.set_promotion_active_v1(p_tenant_id, p_promotion_id, p_active, 'ai');
  return jsonb_build_object('savedId', p_promotion_id, 'promotion', public.promotion_snapshot(p_promotion_id));
end $$;
revoke all on function public.usta_set_promotion_active_v1(uuid, uuid, boolean, jsonb) from public, anon;
grant execute on function public.usta_set_promotion_active_v1(uuid, uuid, boolean, jsonb) to authenticated;
comment on function public.usta_set_promotion_active_v1(uuid, uuid, boolean, jsonb) is
  'Usta card: pause or resume an offer (set_promotion_active_v1 with source ai), refused as stale when it changed meanwhile.';

-- Delete an unused offer from Usta's card: only the owner (Usta: "löschen nur vorschlagen und annehmen tue ich"); an
-- admin is refused with owner_only. delete_promotion_v1 with source 'ai' keeps refusing an offer in use.
create function public.usta_delete_promotion_v1(p_tenant_id uuid, p_promotion_id uuid, p_expected jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  v_role := public.usta_area_role(p_tenant_id, 'promotions', 'propose');
  if v_role is distinct from 'owner' then
    raise exception 'Only the owner deletes' using errcode = '42501', hint = 'owner_only';
  end if;
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if p_expected is null or public.promotion_snapshot(p_promotion_id) is distinct from p_expected then perform public.usta_raise_stale(); end if;
  perform public.delete_promotion_v1(p_tenant_id, p_promotion_id, 'ai');
  return jsonb_build_object('deletedId', p_promotion_id);
end $$;
revoke all on function public.usta_delete_promotion_v1(uuid, uuid, jsonb) from public, anon;
grant execute on function public.usta_delete_promotion_v1(uuid, uuid, jsonb) to authenticated;
comment on function public.usta_delete_promotion_v1(uuid, uuid, jsonb) is
  'Usta card: delete an unused offer (delete_promotion_v1 with source ai). Owner only (hint owner_only).';

-- ---------------------------------------------------------------------------------------------
-- Treueprogramm
-- ---------------------------------------------------------------------------------------------
-- The stamp cards as get_loyalty_cards_v1 shows them, with counts per card (customer accounts with at least one open
-- stamp, open stamps, accounts with a reward ready, rewards redeemed in the last 30 days), the totals, the plan values
-- without the terms text (hasTerms only), the cost report of the last 30 days and the catalogue names. Counts only:
-- never a customer, an account, an order or a single redemption.
create function public.usta_loyalty_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; v_tz text; v_today date; v_counts jsonb; v_cost jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'loyalty', 'read');
  v := public.get_loyalty_cards_v1(p_tenant_id);
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_today := (now() at time zone v_tz)::date;
  with stamps as (
    select c.id card_id, c.stamps_required n, k.customer_id, greatest(0, public.loyalty_card_stamps(c, k.customer_id)) stamps
    from public.loyalty_stamp_cards c
    cross join lateral (select distinct o.customer_id from public.orders o
      where o.tenant_id = p_tenant_id and o.channel = 'online' and o.customer_id is not null and o.created_at >= c.created_at) k
    where c.tenant_id = p_tenant_id and c.is_active),
  redeemed as (
    select r.card_id, r.customer_id, o.created_at from public.loyalty_stamp_redemptions r
    join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed'))
  select jsonb_build_object(
    'cards', coalesce((select jsonb_object_agg(c.id::text, jsonb_build_object(
        'collectors', (select count(*) from stamps s where s.card_id = c.id and s.stamps > 0),
        'openStamps', (select coalesce(sum(s.stamps), 0) from stamps s where s.card_id = c.id),
        'rewardsReady', (select count(*) from stamps s where s.card_id = c.id and s.stamps >= s.n),
        'redeemed30', (select count(*) from redeemed r where r.card_id = c.id and r.created_at >= now() - interval '30 days')))
      from public.loyalty_stamp_cards c where c.tenant_id = p_tenant_id), '{}'::jsonb),
    'members', (select count(distinct customer_id) from (select customer_id from stamps where stamps > 0
      union select customer_id from redeemed where created_at >= now() - interval '12 months') m),
    'redeemedTotal', (select count(*) from redeemed),
    'redeemed30', (select count(*) from redeemed where created_at >= now() - interval '30 days'),
    'rewardsReady', (select count(*) from stamps where stamps >= n))
  into v_counts;
  v_cost := public.get_loyalty_cost_stats_v1(p_tenant_id, v_today - 29, v_today);
  return jsonb_build_object('serverTime', now(), 'timeZone', v_tz,
    'cards', coalesce((select jsonb_agg(c || coalesce(v_counts->'cards'->(c->>'id'), '{}'::jsonb) order by ord)
      from jsonb_array_elements(v->'cards') with ordinality x(c, ord)), '[]'::jsonb),
    'settings', (v->'settings') - 'termsText' || jsonb_build_object('hasTerms', nullif(btrim(coalesce(v->'settings'->>'termsText', '')), '') is not null),
    'totals', v_counts - 'cards',
    'cost30', jsonb_build_object('costCents', v_cost->'costCents', 'redeemed', v_cost->'redeemed',
      'plannedCostCents', v_cost->'plannedCostCents', 'loyaltyRevenueCents', v_cost->'loyaltyRevenueCents',
      'coverage', v_cost->'coverage'->'light', 'redemptionRate', v_cost->'redemptionRate'->'rate'),
    'catalog', public.usta_catalog_names(p_tenant_id));
end $$;
revoke all on function public.usta_loyalty_read_v1(uuid) from public, anon;
grant execute on function public.usta_loyalty_read_v1(uuid) to authenticated;
comment on function public.usta_loyalty_read_v1(uuid) is
  'Usta in Treueprogramm: stamp cards, plan values (no terms text) and counts only. Read-only; no customer, no order.';

-- Create (without id) or change a stamp card from Usta's card (save_loyalty_card_v1 with source 'ai'); p_expected is
-- loyalty_card_snapshot as the card showed it (null for a new card), else stale. A stamp card is never deleted.
create function public.usta_save_loyalty_card_v1(p_tenant_id uuid, p_card jsonb, p_expected jsonb default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_saved jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'loyalty', 'propose');
  if p_card is null or jsonb_typeof(p_card) <> 'object' then raise exception 'invalid stamp card' using errcode = '22023'; end if;
  begin
    v_id := (p_card->>'id')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid stamp card' using errcode = '22023';
  end;
  if v_id is not null then
    perform 1 from public.loyalty_stamp_cards where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'stamp card not found' using errcode = 'P0002'; end if;
    if p_expected is null or public.loyalty_card_snapshot(v_id) is distinct from p_expected then perform public.usta_raise_stale(); end if;
  elsif p_expected is not null then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  v_saved := public.save_loyalty_card_v1(p_tenant_id, p_card, 'ai');
  return jsonb_build_object('savedId', v_saved->'savedId', 'created', v_id is null,
    'card', public.loyalty_card_snapshot((v_saved->>'savedId')::uuid));
end $$;
revoke all on function public.usta_save_loyalty_card_v1(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.usta_save_loyalty_card_v1(uuid, jsonb, jsonb) to authenticated;
comment on function public.usta_save_loyalty_card_v1(uuid, jsonb, jsonb) is
  'Usta card: create or change a stamp card (save_loyalty_card_v1 with source ai), refused as stale when it changed meanwhile.';

-- The plan values of the loyalty programme from Usta's card: p_settings {plannedRedemptionRate, costBudgetPercent,
-- plannedNetRevenueCents}; the terms text (a legal text) is never taken from the chat: the stored one is sent along.
-- p_expected: the three values as the card showed them, else stale.
create function public.usta_save_loyalty_settings_v1(p_tenant_id uuid, p_settings jsonb, p_expected jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_now jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'loyalty', 'propose');
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_settings) k where k not in ('plannedRedemptionRate', 'costBudgetPercent', 'plannedNetRevenueCents'))
     or not (p_settings ? 'plannedRedemptionRate' and p_settings ? 'costBudgetPercent' and p_settings ? 'plannedNetRevenueCents') then
    raise exception 'invalid loyalty settings' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_now := public.loyalty_settings_snapshot(p_tenant_id);
  if p_expected is null or (v_now - 'termsText') is distinct from p_expected then perform public.usta_raise_stale(); end if;
  perform public.save_loyalty_settings_v1(p_tenant_id, p_settings || jsonb_build_object('termsText', v_now->'termsText'), 'ai');
  return jsonb_build_object('settings', public.loyalty_settings_snapshot(p_tenant_id) - 'termsText');
end $$;
revoke all on function public.usta_save_loyalty_settings_v1(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.usta_save_loyalty_settings_v1(uuid, jsonb, jsonb) to authenticated;
comment on function public.usta_save_loyalty_settings_v1(uuid, jsonb, jsonb) is
  'Usta card: plan values of the loyalty programme (save_loyalty_settings_v1 with source ai); the terms text stays as stored.';

-- ---------------------------------------------------------------------------------------------
-- Liefergebiet
-- ---------------------------------------------------------------------------------------------
-- Delivery on/off, the zones (delivery_settings_snapshot: name, fee, minimum, active, postal codes) and the wait times.
create function public.usta_delivery_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.usta_area_role(p_tenant_id, 'delivery', 'read');
  return public.delivery_settings_snapshot(p_tenant_id)
    || (select jsonb_build_object('pickupMinutes', t.pickup_minutes, 'deliveryMinutes', t.delivery_minutes) from public.tenants t where t.id = p_tenant_id);
end $$;
revoke all on function public.usta_delivery_read_v1(uuid) from public, anon;
grant execute on function public.usta_delivery_read_v1(uuid) to authenticated;
comment on function public.usta_delivery_read_v1(uuid) is
  'Usta in Liefergebiet: delivery on/off, zones with fees, minimums and postal codes, and the wait times. Read-only.';

-- The whole delivery configuration from Usta's card (save_delivery_settings_v1 with source 'ai': the same validation as
-- the admin, one transaction, audited). p_expected: delivery_settings_snapshot as the card showed it, else stale.
-- A zone of p_expected missing from p_settings is a removal: only the owner (hint owner_only).
create function public.usta_save_delivery_settings_v1(p_tenant_id uuid, p_settings jsonb, p_expected jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  v_role := public.usta_area_role(p_tenant_id, 'delivery', 'propose');
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or jsonb_typeof(p_settings->'zones') is distinct from 'array'
     or p_expected is null or jsonb_typeof(p_expected->'zones') is distinct from 'array' then
    raise exception 'Settings need a boolean is_enabled and a zones array' using errcode = '22023', detail = '{"reason":"invalid_payload"}';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  if public.delivery_settings_snapshot(p_tenant_id) is distinct from p_expected then perform public.usta_raise_stale(); end if;
  if v_role is distinct from 'owner' and exists (
      select 1 from jsonb_array_elements(p_expected->'zones') e
      where not exists (select 1 from jsonb_array_elements(p_settings->'zones') z where z->>'id' = e->>'id')) then
    raise exception 'Only the owner removes a delivery zone' using errcode = '42501', hint = 'owner_only';
  end if;
  return public.save_delivery_settings_v1(p_tenant_id, p_settings, 'ai');
end $$;
revoke all on function public.usta_save_delivery_settings_v1(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.usta_save_delivery_settings_v1(uuid, jsonb, jsonb) to authenticated;
comment on function public.usta_save_delivery_settings_v1(uuid, jsonb, jsonb) is
  'Usta card: delivery on/off, zones, fees, minimums, postal codes (save_delivery_settings_v1 with source ai); removing a zone owner only; stale when changed meanwhile.';

-- The wait times the shop shows ("Abholung ca. 15 Min.", "Lieferung ca. 40 Min.", tenants.pickup_minutes /
-- delivery_minutes, 1 to 240 or null) from Usta's card. The admin form keeps writing the columns directly; this path
-- checks 'propose' in Liefergebiet and owner/admin of an active restaurant (tenant_manager_role, source 'ai'), refuses a
-- change made since the card was shown (p_expected {pickupMinutes, deliveryMinutes}) and audits shop.wait_times_updated.
create function public.usta_set_wait_times_v1(p_tenant_id uuid, p_pickup integer, p_delivery integer, p_expected jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'delivery', 'propose');
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), 'ai');
  if (p_pickup is not null and p_pickup not between 1 and 240) or (p_delivery is not null and p_delivery not between 1 and 240) then
    raise exception 'Wait times are 1 to 240 minutes or empty' using errcode = '22023', hint = 'invalid_minutes';
  end if;
  select jsonb_build_object('pickupMinutes', t.pickup_minutes, 'deliveryMinutes', t.delivery_minutes) into v_before
  from public.tenants t where t.id = p_tenant_id for update;
  if p_expected is null or v_before is distinct from p_expected then perform public.usta_raise_stale(); end if;
  update public.tenants set pickup_minutes = p_pickup, delivery_minutes = p_delivery where id = p_tenant_id;
  v_after := jsonb_build_object('pickupMinutes', p_pickup, 'deliveryMinutes', p_delivery);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, 'ai', 'shop.wait_times_updated', p_tenant_id::text, v_before, v_after);
  end if;
  return v_after || jsonb_build_object('changed', v_after is distinct from v_before);
end $$;
revoke all on function public.usta_set_wait_times_v1(uuid, integer, integer, jsonb) from public, anon;
grant execute on function public.usta_set_wait_times_v1(uuid, integer, integer, jsonb) to authenticated;
comment on function public.usta_set_wait_times_v1(uuid, integer, integer, jsonb) is
  'Usta card: pickup and delivery minutes of the shop, audited shop.wait_times_updated; stale when changed meanwhile.';

-- ---------------------------------------------------------------------------------------------
-- AI metering: Usta's questions in Angebote/Rabatte, Treueprogramm and Liefergebiet (docs/KI_VERBRAUCH.md)
-- ---------------------------------------------------------------------------------------------
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
    'agent.hours','agent.stats','agent.staff','agent.haccp','agent.promotions','agent.loyalty','agent.delivery'));

-- As in 202612022101, with the features of Stufe 2 ('agent.hours', 'agent.stats'), Stufe 3 ('agent.staff',
-- 'agent.haccp') and Stufe 4 ('agent.promotions', 'agent.loyalty', 'agent.delivery').
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
      'agent.hours','agent.stats','agent.staff','agent.haccp','agent.promotions','agent.loyalty','agent.delivery') then
    raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature';
  end if;
  if p_model is null or p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$' then
    raise exception 'Invalid model' using errcode = '22023', hint = 'invalid_model';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or coalesce(p_output_tokens, 0) < 0
     or coalesce(p_cache_write_tokens, 0) < 0 or coalesce(p_cache_read_tokens, 0) < 0 then
    raise exception 'Invalid token count' using errcode = '22023', hint = 'invalid_tokens';
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'Invalid request id' using errcode = '22023', hint = 'invalid_request_id';
  end if;
  select * into v_price from public.ai_price_table where model = p_model;
  if v_price.model is null then select * into v_price from public.ai_price_table where model = '*'; end if;
  if v_price.model is null then raise exception 'No price for this model' using errcode = 'P0002', hint = 'no_price'; end if;
  v_cost := public.ai_call_cost_eur(v_price, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0));
  insert into public.ai_usage_events(tenant_id, feature, model, priced_as, input_tokens, output_tokens, cache_write_tokens,
    cache_read_tokens, cost_eur, request_id)
  values (p_tenant_id, p_feature, p_model, v_price.model, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0), v_cost, p_request_id)
  on conflict (tenant_id, request_id) do nothing returning id into v_id;
  s := public.ai_budget_state(p_tenant_id);
  return jsonb_build_object('recorded', v_id is not null, 'costEur', case when v_id is null then 0 else round(v_cost, 6) end,
    'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'paused', s->'paused');
end $$;
revoke all on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) from public, anon, authenticated;
grant execute on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) to service_role;
