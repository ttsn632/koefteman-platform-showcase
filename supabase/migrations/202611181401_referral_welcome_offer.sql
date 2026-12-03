-- Freunde werben: the 1-€ offer in the shop, an offer for every customer account and the terms page
-- (docs/EMPFEHLUNGEN.md, "Angebot im Shop", "Angebot für Kunden mit Konto", "Teilnahmebedingungen"). The rules of
-- referrals and their rewards do not change; get_my_referral_v1 says more about what is set:
-- * referral_reward_info (referrerReward / inviteeReward / memberReward) also names the coupon's own conditions for the
--   terms page: "minOrderCents" (goods value the coupon needs), "combinable", "endsAt" (end of the promotion or null),
--   "rewardPercent" (free product / buy X get Y) and "productIds" (see referral_reward_products).
-- * Every own reward ("rewards") also carries the reward info of its promotion (type, amounts, "productIds", ...), so
--   the shop can show the price and put the product of a welcome reward ("Köfte-Brötchen für 1 €") into the cart
--   together with its code.
-- * The program also names its brake: "maxRewardsPerPeriod" (null = none) and "rewardPeriodDays".
-- * Account offer (owner 18.11.2026: also customers who already have an account get the 1-€ offer, once):
--   referral_settings.member_promotion_id, an optional coupon promotion. While the program is on and the promotion is
--   active and running, every customer account that already existed when the owner set this promotion
--   (referral_settings.member_offer_since; the earlier of the customer row and the sign-up in auth.users counts, as
--   the customer row is only created at the first signed-in call) gets it once as a personal single-use code (the same kind of code as the
--   rewards: coupon_codes.is_referral_reward, refused at the order for any other account or a guest), issued when the
--   customer takes it (take_member_offer_v1; get_my_referral_v1 "memberOffer" shows it). Accounts created later get the
--   1-€ offer only through a friend's link (welcome reward). One 1-€ offer per account: an account with a welcome reward
--   gets no account offer, and an account that took the account offer gets no welcome reward when it claims a link
--   later (the referral is still recorded, so the referrer is rewarded). Another promotion picked later can be had once
--   more. save_referral_settings_v1 takes the optional key "memberPromotionId" (without it the offer stays as it is);
--   member_offer_since is set when a promotion is picked, kept while it stays the same and cleared with it; the
--   snapshot ("memberOfferSince"), the audit and get_referral_program_v1 name both; a promotion in use as account offer
--   is not deletable.
-- Product ids only, of this tenant's own promotion targets: nothing about other customers.

alter table public.referral_settings add column member_promotion_id uuid, add column member_offer_since timestamptz,
  add constraint referral_settings_member_offer_since check ((member_promotion_id is null) = (member_offer_since is null)),
  add constraint referral_settings_member_promotion_fkey foreign key (tenant_id, member_promotion_id, promotion_trigger)
    references public.promotions(tenant_id, id, trigger);
comment on column public.referral_settings.member_promotion_id is
  'Optional offer for every customer account that existed at member_offer_since, once as a personal single-use code of this coupon promotion; null = none (default).';
comment on column public.referral_settings.member_offer_since is
  'When member_promotion_id was set: accounts created later get no account offer.';

create table public.referral_member_offers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null,
  promotion_id uuid not null,
  promotion_trigger text not null default 'coupon' check (promotion_trigger = 'coupon'),
  coupon_code_id uuid not null unique,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  -- Once per account and offer promotion.
  unique (tenant_id, customer_id, promotion_id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, promotion_id, promotion_trigger) references public.promotions(tenant_id, id, trigger),
  foreign key (tenant_id, coupon_code_id) references public.coupon_codes(tenant_id, id)
);
create index referral_member_offers_promotion_idx on public.referral_member_offers(tenant_id, promotion_id);
comment on table public.referral_member_offers is
  'The account offer of Freunde werben: the personal single-use code each customer account got of the offer promotion.';
alter table public.referral_member_offers enable row level security;
revoke all on public.referral_member_offers from public, anon, authenticated;
grant select on public.referral_member_offers to authenticated;
grant select, insert, update, delete on public.referral_member_offers to service_role;
create policy referral_member_offers_manager_select on public.referral_member_offers for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- The code is personal like a reward code: another account or a guest gets the order refused (coupon_not_available).
create function public.guard_member_offer_redemption() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.referral_member_offers m where m.coupon_code_id = new.coupon_code_id
      and m.customer_id is distinct from new.customer_id) then
    raise exception 'Coupon code does not apply' using errcode = '22023', hint = 'coupon_not_available';
  end if;
  return new;
end $$;
revoke all on function public.guard_member_offer_redemption() from public, anon, authenticated;
create trigger promotion_redemptions_member_offer_code before insert on public.promotion_redemptions
  for each row when (new.coupon_code_id is not null) execute function public.guard_member_offer_redemption();
-- Deleted with the account: the code goes along (deleted when unused, else switched off), as for the rewards.
create trigger referral_member_offers_code after delete on public.referral_member_offers
  for each row execute function public.referral_reward_grant_deleted();

-- The products a reward coupon is for, in the shop's order: a free product or buy-X-get-Y gives its reward targets,
-- every other type its included qualifier products. Categories and excluded products are not listed (the shop then
-- shows no product for it). Products that are not available or sold out are left out.
create function public.referral_reward_products(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(pr.id order by pr.sort_order, pr.name, pr.id), '[]'::jsonb)
  from public.promotions p
  join public.promotion_targets t on t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.product_id is not null and not t.exclude
    and t.role = case when p.type in ('free_product', 'buy_x_get_y') then 'reward' else 'qualifier' end
  join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id and pr.is_available and not pr.is_sold_out
  where p.id = p_promotion_id
$$;
revoke all on function public.referral_reward_products(uuid) from public, anon, authenticated;

create or replace function public.referral_reward_info(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('label', p.public_label, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents,
    'minOrderCents', p.min_order_cents, 'combinable', p.is_combinable, 'endsAt', p.ends_at, 'rewardPercent', p.reward_percent,
    'productIds', public.referral_reward_products(p.id))
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.referral_reward_info(uuid) from public, anon, authenticated;

-- The account offer of a signed-in customer (see above): null when there is none for this account (no offer set, or
-- never issued and not running, the account created after member_offer_since or with a welcome reward), else the coupon's info with "status" (available,
-- redeemed, unavailable) and "code" (only while available and issued). p_issue: issue the personal code now if it is
-- available and not issued yet (take_member_offer_v1, when the customer takes the offer); loading the program never
-- issues, so a friend who registers through a link is claimed (welcome reward) before anything is issued. The customer
-- row is locked while issuing, so two calls at once issue one code.
create function public.referral_member_offer(p_settings public.referral_settings, p_customer_id uuid, p_issue boolean) returns jsonb
language plpgsql volatile set search_path = public, pg_temp as $$
declare p public.promotions; m public.referral_member_offers; c public.coupon_codes; v_running boolean; v_status text;
  v_created timestamptz; begin
  if p_settings.member_promotion_id is null then return null; end if;
  select * into p from public.promotions where tenant_id = p_settings.tenant_id and id = p_settings.member_promotion_id;
  if not found then return null; end if;
  v_running := p.is_active and (p.starts_at is null or p.starts_at <= now()) and (p.ends_at is null or p.ends_at > now());
  if p_issue then perform 1 from public.customers where id = p_customer_id for update; end if;
  select least(cu.created_at, u.created_at) into v_created
  from public.customers cu left join auth.users u on u.id = cu.auth_user_id where cu.id = p_customer_id;
  select * into m from public.referral_member_offers where tenant_id = p.tenant_id and customer_id = p_customer_id and promotion_id = p.id;
  if not found then
    if not v_running or v_created > p_settings.member_offer_since or exists (select 1 from public.referral_reward_grants g where g.tenant_id = p.tenant_id
        and g.customer_id = p_customer_id and g.recipient = 'invitee') then
      return null;
    end if;
    if not p_issue then return public.referral_reward_info(p.id) || jsonb_build_object('status', 'available', 'code', null); end if;
    insert into public.referral_member_offers(tenant_id, customer_id, promotion_id, coupon_code_id)
    values (p.tenant_id, p_customer_id, p.id, public.referral_issue_code(p.tenant_id, p.id)) returning * into m;
  end if;
  select * into c from public.coupon_codes where id = m.coupon_code_id;
  v_status := case when public.referral_code_redeemed(m.tenant_id, m.coupon_code_id) then 'redeemed'
    when c.is_active and v_running then 'available' else 'unavailable' end;
  return public.referral_reward_info(p.id) || jsonb_build_object('status', v_status,
    'code', case when v_status = 'available' then c.code end);
end $$;
revoke all on function public.referral_member_offer(public.referral_settings, uuid, boolean) from public, anon, authenticated;

-- A grant as in 202610241401, but no welcome reward for an account that took the account offer (one 1-€ offer per
-- account; claim_referral_v1 still records the referral). Claim and take_member_offer_v1 both lock the customer row.
create or replace function public.referral_grant(p_referral public.referrals, p_recipient text, p_customer_id uuid, p_promotion_id uuid,
  p_order_id uuid, p_hold_reasons text[]) returns uuid
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_id uuid; v_held boolean := cardinality(p_hold_reasons) > 0; begin
  if p_recipient = 'invitee' and exists (select 1 from public.referral_member_offers m where m.tenant_id = p_referral.tenant_id
      and m.customer_id = p_customer_id) then
    return null;
  end if;
  insert into public.referral_reward_grants(tenant_id, referral_id, recipient, customer_id, promotion_id, coupon_code_id, order_id, status, hold_reasons,
    decided_at)
  values (p_referral.tenant_id, p_referral.id, p_recipient, p_customer_id, p_promotion_id,
    case when not v_held then public.referral_issue_code(p_referral.tenant_id, p_promotion_id) end,
    p_order_id, case when v_held then 'held' else 'active' end, p_hold_reasons, case when not v_held then now() end)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.referral_grant(public.referrals, text, uuid, uuid, uuid, text[]) from public, anon, authenticated;

-- take_member_offer_v1(tenant): the signed-in customer takes the account offer ("Ab in den Wagen"): its personal code
-- is issued once and returned as in get_my_referral_v1 "memberOffer" ({"code", "status", "label", ...}), or null when
-- the program is off or there is no offer for this account. Signed out: 42501.
create function public.take_member_offer_v1(p_tenant_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.referral_settings; v_customer public.customers; begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select rs.* into s from public.referral_settings rs join public.tenants t on t.id = rs.tenant_id and t.is_active
  where rs.tenant_id = p_tenant_id and rs.is_enabled;
  if s.tenant_id is null then return null; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  return public.referral_member_offer(s, v_customer.id, true);
end $$;
revoke all on function public.take_member_offer_v1(uuid) from public, anon;
grant execute on function public.take_member_offer_v1(uuid) to authenticated;

-- get_my_referral_v1(tenant, device): as in 202610241901, plus "maxRewardsPerPeriod", "rewardPeriodDays" and
-- "memberReward" (the account offer's coupon, null without one) for everyone, the reward info per own reward and
-- "memberOffer" (referral_member_offer) when signed in.
create or replace function public.get_my_referral_v1(p_tenant_id uuid, p_device_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.referral_settings; v_customer public.customers; v_code public.referral_codes; v_base jsonb; begin
  select rs.* into s from public.referral_settings rs join public.tenants t on t.id = rs.tenant_id and t.is_active
  where rs.tenant_id = p_tenant_id and rs.is_enabled;
  v_base := jsonb_build_object('enabled', s.tenant_id is not null, 'signedIn', auth.uid() is not null, 'minOrderCents', s.min_order_cents,
    'referrerReward', public.referral_reward_info(s.referrer_promotion_id), 'inviteeReward', public.referral_reward_info(s.invitee_promotion_id),
    'maxRewardsPerPeriod', s.max_rewards_per_period, 'rewardPeriodDays', s.reward_period_days,
    'memberReward', public.referral_reward_info(s.member_promotion_id));
  if s.tenant_id is null or auth.uid() is null then return v_base; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  v_code := public.ensure_referral_code(p_tenant_id, v_customer.id, v_customer.referral_code);
  if p_device_id is not null then perform public.referral_note_signals(p_tenant_id, v_customer.id, p_device_id); end if;
  return v_base || jsonb_build_object('code', v_code.code, 'memberOffer', public.referral_member_offer(s, v_customer.id, false),
    'stats', (select jsonb_build_object('invited', count(*), 'pending', count(*) filter (where r.status = 'pending'),
        'rewarded', count(*) filter (where r.status = 'rewarded'), 'held', count(*) filter (where r.status = 'held'))
      from public.referrals r where r.referrer_customer_id = v_customer.id),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('claimedAt', x.claimed_at, 'status', case x.status when 'pending' then 'pending'
          when 'held' then 'review' when 'rewarded' then 'rewarded' else 'closed' end) order by x.claimed_at desc, x.id)
      from (select r.id, r.claimed_at, r.status from public.referrals r where r.referrer_customer_id = v_customer.id
        order by r.claimed_at desc, r.id limit 100) x), '[]'::jsonb),
    'rewards', coalesce((select jsonb_agg(public.referral_reward_info(p.id) || jsonb_build_object('id', g.id, 'recipient', g.recipient,
        'code', case when g.status = 'active' then c.code end, 'label', p.public_label,
        'status', case when g.status <> 'active' then g.status when public.referral_code_redeemed(g.tenant_id, g.coupon_code_id) then 'redeemed'
          when c.is_active and p.is_active and (p.ends_at is null or p.ends_at > now()) then 'available' else 'unavailable' end,
        'createdAt', g.created_at) order by g.created_at desc, g.id)
      from public.referral_reward_grants g join public.promotions p on p.id = g.promotion_id
      left join public.coupon_codes c on c.id = g.coupon_code_id
      where g.customer_id = v_customer.id), '[]'::jsonb),
    'referredBy', (select jsonb_build_object('status', r.status, 'claimedAt', r.claimed_at) from public.referrals r where r.invitee_customer_id = v_customer.id));
end $$;

-- Admin: the snapshot (and so get_referral_program_v1 and the audit) names the account offer.
create or replace function public.referral_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('isEnabled', coalesce(s.is_enabled, false), 'minOrderCents', coalesce(s.min_order_cents, 0),
    'referrerPromotionId', s.referrer_promotion_id, 'inviteePromotionId', s.invitee_promotion_id,
    'maxRewardsPerPeriod', case when s.tenant_id is null then 5 else s.max_rewards_per_period end,
    'rewardPeriodDays', coalesce(s.reward_period_days, 30), 'requiresApproval', coalesce(s.requires_approval, false),
    'memberPromotionId', s.member_promotion_id, 'memberOfferSince', s.member_offer_since)
  from (select 1) x left join public.referral_settings s on s.tenant_id = p_tenant_id
$$;

-- save_referral_settings_v1(tenant, settings, source): as in 202610241401, plus the optional key "memberPromotionId"
-- (a coupon promotion of the tenant or null; without the key the account offer stays as it is) and its cut-off
-- member_offer_since (now when another promotion is picked, kept while the same, null without one).
create or replace function public.save_referral_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_settings; v_referrer uuid; v_invitee uuid; v_member uuid; v_min numeric; v_max numeric; v_days numeric;
  v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or (select count(*) from jsonb_object_keys(j) k where k in ('isEnabled','minOrderCents','referrerPromotionId','inviteePromotionId',
       'maxRewardsPerPeriod','rewardPeriodDays','requiresApproval')) <> 7
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('isEnabled','minOrderCents','referrerPromotionId','inviteePromotionId',
       'maxRewardsPerPeriod','rewardPeriodDays','requiresApproval','memberPromotionId'))
     or (j ? 'memberPromotionId' and jsonb_typeof(j -> 'memberPromotionId') not in ('string', 'null'))
     or jsonb_typeof(j -> 'isEnabled') <> 'boolean' or jsonb_typeof(j -> 'requiresApproval') <> 'boolean'
     or jsonb_typeof(j -> 'minOrderCents') <> 'number' or jsonb_typeof(j -> 'rewardPeriodDays') <> 'number'
     or jsonb_typeof(j -> 'maxRewardsPerPeriod') not in ('number', 'null')
     or jsonb_typeof(j -> 'referrerPromotionId') not in ('string', 'null') or jsonb_typeof(j -> 'inviteePromotionId') not in ('string', 'null') then
    raise exception 'invalid referral settings' using errcode = '22023';
  end if;
  begin
    v_referrer := (j ->> 'referrerPromotionId')::uuid;
    v_invitee := (j ->> 'inviteePromotionId')::uuid;
    -- Without the key the account offer stays as it is (callers from before 202611181401 send seven keys).
    v_member := case when j ? 'memberPromotionId' then (j ->> 'memberPromotionId')::uuid
      else (select member_promotion_id from public.referral_settings where tenant_id = p_tenant_id) end;
  exception when invalid_text_representation then
    raise exception 'invalid referral settings' using errcode = '22023';
  end;
  v_min := (j ->> 'minOrderCents')::numeric; v_max := (j ->> 'maxRewardsPerPeriod')::numeric; v_days := (j ->> 'rewardPeriodDays')::numeric;
  if v_min <> trunc(v_min) or v_min not between 0 and 10000000 or v_days <> trunc(v_days) or v_days not between 1 and 365
     or (v_max is not null and (v_max <> trunc(v_max) or v_max not between 1 and 1000))
     or ((j ->> 'isEnabled')::boolean and v_referrer is null) then
    raise exception 'invalid referral settings' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(array[v_referrer, v_invitee, v_member]) x(id) where id is not null
      and not exists (select 1 from public.promotions p where p.tenant_id = p_tenant_id and p.id = x.id)) then
    raise exception 'unknown promotion' using errcode = '22023';
  end if;
  if exists (select 1 from public.promotions p where p.tenant_id = p_tenant_id and p.id in (v_referrer, v_invitee, v_member) and p.trigger <> 'coupon') then
    raise exception 'not a coupon promotion' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_before := public.referral_settings_snapshot(p_tenant_id);
  insert into public.referral_settings(tenant_id, is_enabled, min_order_cents, referrer_promotion_id, invitee_promotion_id, max_rewards_per_period,
    reward_period_days, requires_approval, member_promotion_id, member_offer_since, updated_at)
  values (p_tenant_id, (j ->> 'isEnabled')::boolean, v_min, v_referrer, v_invitee, v_max, v_days, (j ->> 'requiresApproval')::boolean, v_member,
    case when v_member is not null then now() end, now())
  on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, min_order_cents = excluded.min_order_cents,
    referrer_promotion_id = excluded.referrer_promotion_id, invitee_promotion_id = excluded.invitee_promotion_id,
    max_rewards_per_period = excluded.max_rewards_per_period, reward_period_days = excluded.reward_period_days,
    requires_approval = excluded.requires_approval, member_promotion_id = excluded.member_promotion_id,
    member_offer_since = case when excluded.member_promotion_id is not distinct from referral_settings.member_promotion_id
      then referral_settings.member_offer_since else excluded.member_offer_since end, updated_at = now();
  v_after := public.referral_settings_snapshot(p_tenant_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'referral_settings.updated', p_tenant_id::text, v_before, v_after);
  end if;
  return public.get_referral_program_v1(p_tenant_id);
end $$;

-- get_referral_program_v1(tenant): as in 202610241901, stats also "memberOffers" (account offers issued) and
-- "memberOffersRedeemed".
create or replace function public.get_referral_program_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', public.referral_settings_snapshot(p_tenant_id),
    'stats', (select jsonb_build_object('codes', (select count(*) from public.referral_codes where tenant_id = p_tenant_id),
        'referrals', count(*), 'pending', count(*) filter (where r.status = 'pending'), 'held', count(*) filter (where r.status = 'held'),
        'rewarded', count(*) filter (where r.status = 'rewarded'), 'limitReached', count(*) filter (where r.status = 'limit_reached'),
        'rejected', count(*) filter (where r.status = 'rejected'), 'qualified', count(*) filter (where r.qualified_at is not null),
        'cancelled', count(*) filter (where r.decision = 'cancelled'), 'fraud', count(*) filter (where r.decision = 'fraud'))
      from public.referrals r where r.tenant_id = p_tenant_id)
      || (select jsonb_build_object('rewardsActive', count(*) filter (where g.status = 'active' and not public.referral_code_redeemed(g.tenant_id, g.coupon_code_id)),
        'rewardsRedeemed', count(*) filter (where g.status = 'active' and public.referral_code_redeemed(g.tenant_id, g.coupon_code_id)),
        'rewardsHeld', count(*) filter (where g.status = 'held'), 'rewardsRevoked', count(*) filter (where g.status = 'revoked'))
        from public.referral_reward_grants g where g.tenant_id = p_tenant_id)
      || (select jsonb_build_object('memberOffers', count(*), 'memberOffersRedeemed', count(*) filter (where public.referral_code_redeemed(m.tenant_id, m.coupon_code_id)))
        from public.referral_member_offers m where m.tenant_id = p_tenant_id));
end $$;

-- get_promotions_v1 / delete_promotion_v1: as in 202610241401; a promotion set as account offer or with account offers
-- issued is in use (not deletable, 'promotion in use').
create or replace function public.get_promotions_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'promotions', coalesce((
      select jsonb_agg(public.promotion_snapshot(p.id) || jsonb_build_object('id', p.id, 'createdAt', p.created_at,
          'updatedAt', p.updated_at, 'uses', u.uses, 'discountCents', u.discount_cents,
          'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = p.tenant_id and r.promotion_id = p.id)
            and not exists (select 1 from public.referral_settings s where s.tenant_id = p.tenant_id and p.id in (s.referrer_promotion_id, s.invitee_promotion_id, s.member_promotion_id))
            and not exists (select 1 from public.referral_reward_grants g where g.tenant_id = p.tenant_id and g.promotion_id = p.id)
            and not exists (select 1 from public.referral_member_offers m where m.tenant_id = p.tenant_id and m.promotion_id = p.id),
          'codes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'maxUses', c.max_uses,
              'isActive', c.is_active, 'createdAt', c.created_at,
              'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id),
              'uses', (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
                where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
            order by c.created_at, c.code) from public.coupon_codes c where c.tenant_id = p.tenant_id and c.promotion_id = p.id
              and not public.is_referral_reward_code(c.id)), '[]'::jsonb))
        order by p.created_at desc, p.id)
      from public.promotions p
      cross join lateral (select count(*) uses, coalesce(sum(r.discount_cents + r.delivery_discount_cents), 0) discount_cents
        from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
        where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) u
      where p.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;

create or replace function public.delete_promotion_v1(p_tenant_id uuid, p_promotion_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and promotion_id = p_promotion_id)
     or exists (select 1 from public.referral_settings s where s.tenant_id = p_tenant_id and p_promotion_id in (s.referrer_promotion_id, s.invitee_promotion_id, s.member_promotion_id))
     or exists (select 1 from public.referral_reward_grants g where g.tenant_id = p_tenant_id and g.promotion_id = p_promotion_id)
     or exists (select 1 from public.referral_member_offers m where m.tenant_id = p_tenant_id and m.promotion_id = p_promotion_id) then
    raise exception 'promotion in use' using errcode = '23503';
  end if;
  v_before := public.promotion_snapshot(p_promotion_id) || jsonb_build_object('codes', coalesce((select jsonb_agg(code order by code)
    from public.coupon_codes where tenant_id = p_tenant_id and promotion_id = p_promotion_id), '[]'::jsonb));
  delete from public.promotions where id = p_promotion_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'promotion.deleted', p_promotion_id::text, v_before, null);
  return public.get_promotions_v1(p_tenant_id);
end $$;
