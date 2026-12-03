-- Referral admin and customer account (docs/EMPFEHLUNGEN.md, plan C2) on top of the referral core (202610241401):
-- * Marketing -> Empfehlungen: owners and admins cancel a referral (Storno) or mark it as fraud (Betrug):
--   cancel_referral_v1 ends it (status rejected, referrals.decision cancelled or fraud), rejects its held rewards and
--   revokes its active rewards whose code no order uses; a used reward stays, its code is switched off. A referral
--   marked as fraud is final. Audited, same calls for admin UI, API and AI.
-- * get_referral_program_v1 counts also qualified, cancelled and fraud referrals; list_referrals_v1 shows the decision
--   and filters by "review" (a reward waits for approval).
-- * Customer account "Freunde werben": get_my_referral_v1 also lists the customer's own invites as date and status
--   only: no name, e-mail or phone of the invited person.

alter table public.referrals add column decision text check (decision in ('cancelled', 'fraud')),
  add column decided_at timestamptz,
  add constraint referrals_decision_status_check check (decision is null or status = 'rejected');
comment on column public.referrals.decision is
  'Set by an owner or admin: cancelled (Storno) or fraud (Betrug). The referral is rejected and gets no reward; fraud is final.';

-- ---------------------------------------------------------------------------------------------
-- cancel_referral_v1(tenant, referral, fraud, source): ends a referral by hand. Held rewards are rejected; an active
-- reward whose code no counting order uses is revoked (code off); a used one stays, its code is switched off as well.
-- The referral becomes rejected with decision cancelled (fraud false) or fraud (fraud true) and never gets a later
-- reward. A cancelled or rejected referral can still be marked as fraud; one marked as fraud cannot be changed.
-- Refusals: 'invalid decision', 'referral closed' (22023), 'referral not found' (P0002), role 42501. Audited as
-- referral.cancelled / referral.marked_fraud. Returns {"referralId", "status", "decision", "rewards": [{"id",
-- "recipient", "status" (rejected | revoked | redeemed)}]}.
-- ---------------------------------------------------------------------------------------------
create function public.cancel_referral_v1(p_tenant_id uuid, p_referral_id uuid, p_fraud boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; r public.referrals; g public.referral_reward_grants; v_decision text; v_rewards jsonb := '[]'; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_fraud is null then raise exception 'invalid decision' using errcode = '22023'; end if;
  -- Same lock order as the order trigger and the review: referral, grants, codes.
  select * into r from public.referrals where id = p_referral_id and tenant_id = p_tenant_id for update;
  if r.id is null then raise exception 'referral not found' using errcode = 'P0002'; end if;
  if r.decision = 'fraud' or (r.status = 'rejected' and not p_fraud) then raise exception 'referral closed' using errcode = '22023'; end if;
  v_decision := case when p_fraud then 'fraud' else 'cancelled' end;
  for g in select * from public.referral_reward_grants where referral_id = r.id and status in ('held', 'active') order by created_at, id for update loop
    if g.status = 'held' then
      update public.referral_reward_grants set status = 'rejected', decided_at = now() where id = g.id;
      v_rewards := v_rewards || jsonb_build_object('id', g.id, 'recipient', g.recipient, 'status', 'rejected');
    else
      -- An order that redeems the code waits here (the order RPC locks a code with max_uses), or is seen below.
      perform 1 from public.coupon_codes where id = g.coupon_code_id for update;
      update public.coupon_codes set is_active = false where id = g.coupon_code_id;
      if public.referral_code_redeemed(g.tenant_id, g.coupon_code_id) then
        v_rewards := v_rewards || jsonb_build_object('id', g.id, 'recipient', g.recipient, 'status', 'redeemed');
      else
        update public.referral_reward_grants set status = 'revoked', revoked_at = now() where id = g.id;
        v_rewards := v_rewards || jsonb_build_object('id', g.id, 'recipient', g.recipient, 'status', 'revoked');
      end if;
    end if;
  end loop;
  update public.referrals set status = 'rejected', decision = v_decision, decided_at = now(), updated_at = now() where id = r.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, case when p_fraud then 'referral.marked_fraud' else 'referral.cancelled' end, r.id::text,
    jsonb_build_object('status', r.status, 'decision', r.decision, 'holdReasons', to_jsonb(r.hold_reasons)),
    jsonb_build_object('status', 'rejected', 'decision', v_decision, 'rewards', v_rewards));
  return jsonb_build_object('referralId', r.id, 'status', 'rejected', 'decision', v_decision, 'rewards', v_rewards);
end $$;
revoke all on function public.cancel_referral_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.cancel_referral_v1(uuid, uuid, boolean, text) to authenticated;

-- get_referral_program_v1(tenant): as in 202610241401, stats also "qualified" (a completed qualifying order counts:
-- held, rewarded, limit reached, or rejected after it), "cancelled" and "fraud".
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
        from public.referral_reward_grants g where g.tenant_id = p_tenant_id));
end $$;

-- list_referrals_v1(tenant, status or null, limit, offset): as in 202610241401; status may also be 'review' (a reward of
-- the referral waits for approval, the referrer's or the invitee's), and each row also has "decision" (null, cancelled,
-- fraud) and "decidedAt". Names only, no contact data.
create or replace function public.list_referrals_v1(p_tenant_id uuid, p_status text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rows jsonb; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or (p_status is not null and p_status not in ('pending', 'held', 'rewarded', 'limit_reached', 'rejected', 'review')) then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.row order by x.n), '[]'::jsonb) into v_rows from (
    select row_number() over (order by r.claimed_at desc, r.id) n, jsonb_build_object('id', r.id, 'claimedAt', r.claimed_at, 'status', r.status,
      'holdReasons', to_jsonb(r.hold_reasons), 'qualifiedAt', r.qualified_at, 'decision', r.decision, 'decidedAt', r.decided_at,
      'referrer', jsonb_build_object('customerId', rc.customer_id, 'name', ref.name, 'code', rc.code),
      'invitee', jsonb_build_object('customerId', inv.id, 'name', inv.name),
      'qualifyingOrder', case when o.id is not null then jsonb_build_object('id', o.id, 'orderNumber', o.order_number, 'status', o.status,
        'paymentStatus', o.payment_status, 'subtotalCents', o.subtotal_cents) end,
      'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'recipient', g.recipient, 'status', g.status,
          'holdReasons', to_jsonb(g.hold_reasons), 'code', c.code, 'label', p.public_label,
          'redeemed', g.coupon_code_id is not null and public.referral_code_redeemed(g.tenant_id, g.coupon_code_id),
          'createdAt', g.created_at, 'decidedAt', g.decided_at, 'revokedAt', g.revoked_at) order by g.created_at, g.id)
        from public.referral_reward_grants g join public.promotions p on p.id = g.promotion_id
        left join public.coupon_codes c on c.id = g.coupon_code_id where g.referral_id = r.id), '[]'::jsonb)) row
    from public.referrals r
    join public.referral_codes rc on rc.id = r.referral_code_id
    join public.customers ref on ref.id = r.referrer_customer_id
    join public.customers inv on inv.id = r.invitee_customer_id
    left join public.orders o on o.id = r.qualifying_order_id
    where r.tenant_id = p_tenant_id
      and (p_status is null or r.status = p_status
        or (p_status = 'review' and exists (select 1 from public.referral_reward_grants g where g.referral_id = r.id and g.status = 'held')))
    order by r.claimed_at desc, r.id limit p_limit + 1 offset p_offset) x;
  return jsonb_build_object('referrals', coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(v_rows) with ordinality e(value, n)
      where n <= p_limit), '[]'::jsonb), 'hasMore', jsonb_array_length(v_rows) > p_limit);
end $$;

-- get_my_referral_v1(tenant, device): as in 202610241401; signed in and enabled also "invites": the customer's own
-- invites, newest first, at most 100: {"claimedAt", "status"} with status pending (waits for the first order at or
-- above the minimum), review (the reward waits for the restaurant), rewarded, or closed (no reward: brake, rejected,
-- cancelled or fraud; the reason stays with the restaurant). Nothing about the invited person. Device and connection
-- signals are noted only when a device id is given (the customer opened "Freunde werben"), not on every account visit.
create or replace function public.get_my_referral_v1(p_tenant_id uuid, p_device_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.referral_settings; v_customer public.customers; v_code public.referral_codes; v_base jsonb; begin
  select rs.* into s from public.referral_settings rs join public.tenants t on t.id = rs.tenant_id and t.is_active
  where rs.tenant_id = p_tenant_id and rs.is_enabled;
  v_base := jsonb_build_object('enabled', s.tenant_id is not null, 'signedIn', auth.uid() is not null, 'minOrderCents', s.min_order_cents,
    'referrerReward', public.referral_reward_info(s.referrer_promotion_id), 'inviteeReward', public.referral_reward_info(s.invitee_promotion_id));
  if s.tenant_id is null or auth.uid() is null then return v_base; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  v_code := public.ensure_referral_code(p_tenant_id, v_customer.id, v_customer.referral_code);
  if p_device_id is not null then perform public.referral_note_signals(p_tenant_id, v_customer.id, p_device_id); end if;
  return v_base || jsonb_build_object('code', v_code.code,
    'stats', (select jsonb_build_object('invited', count(*), 'pending', count(*) filter (where r.status = 'pending'),
        'rewarded', count(*) filter (where r.status = 'rewarded'), 'held', count(*) filter (where r.status = 'held'))
      from public.referrals r where r.referrer_customer_id = v_customer.id),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('claimedAt', x.claimed_at, 'status', case x.status when 'pending' then 'pending'
          when 'held' then 'review' when 'rewarded' then 'rewarded' else 'closed' end) order by x.claimed_at desc, x.id)
      from (select r.id, r.claimed_at, r.status from public.referrals r where r.referrer_customer_id = v_customer.id
        order by r.claimed_at desc, r.id limit 100) x), '[]'::jsonb),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'recipient', g.recipient,
        'code', case when g.status = 'active' then c.code end, 'label', p.public_label,
        'status', case when g.status <> 'active' then g.status when public.referral_code_redeemed(g.tenant_id, g.coupon_code_id) then 'redeemed'
          when c.is_active and p.is_active and (p.ends_at is null or p.ends_at > now()) then 'available' else 'unavailable' end,
        'createdAt', g.created_at) order by g.created_at desc, g.id)
      from public.referral_reward_grants g join public.promotions p on p.id = g.promotion_id
      left join public.coupon_codes c on c.id = g.coupon_code_id
      where g.customer_id = v_customer.id), '[]'::jsonb),
    'referredBy', (select jsonb_build_object('status', r.status, 'claimedAt', r.claimed_at) from public.referrals r where r.invitee_customer_id = v_customer.id));
end $$;
