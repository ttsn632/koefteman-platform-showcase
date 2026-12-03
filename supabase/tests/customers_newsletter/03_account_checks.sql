-- Newsletter in the customer account (202611031601, docs/KUNDEN_NEWSLETTER.md): status of the account's own address,
-- sign-up with source 'account' through the same request (consent text and version logged with the account), and the
-- one-click unsubscribe. Runs after 02_checks.sql (restaurant A has the sign-up on, S is suspended). Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into auth.users(id,email,email_confirmed_at,created_at) values
 ('c4000000-0000-4000-8000-000000000301','konto@example.invalid',now(),now()),
 ('c4000000-0000-4000-8000-000000000302','unbestaetigt@example.invalid',null,now()),
 ('c4000000-0000-4000-8000-000000000303','Andere@Example.invalid',now(),now());
insert into nl.actors values ('konto','c4000000-0000-4000-8000-000000000301'),('unconfirmed','c4000000-0000-4000-8000-000000000302'),
 ('andere','c4000000-0000-4000-8000-000000000303');

-- A-00 grants: status and unsubscribe for signed-in customers only; the account request stays service-only.
do $$ declare f text; begin
  foreach f in array array['public.get_my_newsletter_v1(uuid)','public.unsubscribe_my_newsletter_v1(uuid)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  assert not has_function_privilege('authenticated','public.newsletter_account_email()','execute'),'helper reachable';
  assert not exists (select 1 from pg_proc where proname = 'request_newsletter_subscription_v1' and pronargs = 5), 'old 5-argument request left behind';
  assert nl.step('anon', format('select public.get_my_newsletter_v1(%L)::text', 'c4000000-0000-4000-8000-00000000000a')) = 'ERR:42501', 'anon status';
  raise notice 'PASS A-00 account grants: status and unsubscribe for signed-in customers, request service-only';
end $$;

-- A-01 status: hidden when the restaurant offers no newsletter; otherwise the consent text and version and the status
-- of the account's own confirmed address (none before any sign-up).
do $$ declare j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; begin
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', 'c4000000-0000-4000-8000-000000000005'))::jsonb;
  assert j = '{"enabled": false}', 'suspended restaurant ' || j;
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', 'c4000000-0000-4000-8000-00000000000b'))::jsonb;
  assert j = '{"enabled": false}', 'sign-up off ' || j;
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'enabled' = 'true' and j->>'status' = 'none' and j->>'email' = 'konto@example.invalid' and j->>'expired' = 'false'
    and j->>'consentVersion' = 'nl-2026-10-28' and j->>'consentText' = public.newsletter_consent_text('NL Restaurant A'), 'none ' || j;
  j := nl.step('unconfirmed', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'none' and j->'email' = 'null'::jsonb, 'unconfirmed address ' || j;
  raise notice 'PASS A-01 status: off when not offered, consent text and version, none before a sign-up';
end $$;

-- A-02 sign-up from the account: source 'account' needs the account and vice versa; the request is pending, logged with
-- the text shown, its version and the account; the status shows pending until the link is confirmed.
do $$ declare r jsonb; j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; uid constant text := 'c4000000-0000-4000-8000-000000000301'; begin
  perform nl.unlimit();
  assert nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null)::text', a, 'konto@example.invalid', 'account', 'nl-2026-10-28')) = 'ERR:22023', 'account without actor';
  assert nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null,%L)::text', a, 'konto@example.invalid', 'shop_form', 'nl-2026-10-28', uid)) = 'ERR:22023', 'actor without account';
  assert nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null,%L)::text', a, 'konto@example.invalid', 'account', 'nl-2026-01-01', uid))::jsonb->>'status' = 'outdated_consent', 'old version';
  r := nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,%L,%L)::text', a, 'Konto@Example.invalid', 'account', 'nl-2026-10-28', '198.51.100.9', uid))::jsonb;
  assert r->>'status' = 'send' and r->>'email' = 'konto@example.invalid', 'account request ' || r;
  assert exists (select 1 from public.newsletter_consent_events e join public.newsletter_subscribers s on s.id = e.subscriber_id
    where s.email = 'konto@example.invalid' and e.event = 'requested' and e.source = 'account' and e.actor_user_id = uid::uuid
      and e.consent_version = 'nl-2026-10-28' and e.consent_text = public.newsletter_consent_text('NL Restaurant A') and e.network_hash is not null), 'consent log';
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'pending' and j->>'expired' = 'false', 'pending ' || j;
  update public.newsletter_subscribers set token_expires_at = now() - interval '1 minute', requested_at = now() - interval '49 hours'
  where email = 'konto@example.invalid';
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'pending' and j->>'expired' = 'true', 'expired ' || j;
  r := nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null,%L)::text', a, 'konto@example.invalid', 'account', 'nl-2026-10-28', uid))::jsonb;
  assert r->>'status' = 'send' and (r->>'requestCount')::int = 2, 'resend ' || r;
  assert nl.confirm(r->>'token')->>'status' = 'confirmed', 'confirm';
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'confirmed', 'confirmed ' || j;
  -- Another customer sees only the own address.
  j := nl.step('andere', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'none' and j->>'email' = 'andere@example.invalid', 'other account ' || j;
  -- Rate limits as everywhere: three per address and hour.
  perform nl.unlimit();
  for i in 1..3 loop
    r := nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null,%L)::text', a, 'andere@example.invalid', 'account', 'nl-2026-10-28', 'c4000000-0000-4000-8000-000000000303'))::jsonb;
    assert r->>'status' = 'send', 'request ' || i;
  end loop;
  r := nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null,%L)::text', a, 'andere@example.invalid', 'account', 'nl-2026-10-28', 'c4000000-0000-4000-8000-000000000303'))::jsonb;
  assert r->>'status' = 'rate_limited', 'fourth request ' || r;
  raise notice 'PASS A-02 account sign-up: same request with source account and the account logged, pending until confirmed, same limits';
end $$;

-- A-03 one-click unsubscribe: confirmed and pending end, logged with source account and the account; the open link
-- stops working; again is already_unsubscribed; works while the sign-up is off; nothing without a confirmed address.
do $$ declare j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; begin
  j := nl.step('unconfirmed', format('select public.unsubscribe_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'no_email', 'unconfirmed ' || j;
  assert nl.step('anon', format('select public.unsubscribe_my_newsletter_v1(%L)::text', a)) = 'ERR:42501', 'anon unsubscribe';
  j := nl.step('konto', format('select public.unsubscribe_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'unsubscribed', 'unsubscribe confirmed ' || j;
  assert exists (select 1 from public.newsletter_consent_events e join public.newsletter_subscribers s on s.id = e.subscriber_id
    where s.email = 'konto@example.invalid' and s.status = 'unsubscribed' and s.unsubscribed_at is not null and e.event = 'unsubscribed'
      and e.source = 'account' and e.actor_user_id = 'c4000000-0000-4000-8000-000000000301'), 'unsubscribe log';
  j := nl.step('konto', format('select public.get_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'unsubscribed', 'status after ' || j;
  j := nl.step('konto', format('select public.unsubscribe_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'already_unsubscribed', 'again ' || j;
  -- Pending (andere): the confirmation link no longer works afterwards; the sign-up being off does not matter.
  perform nl.step('owner_a', format('select public.set_newsletter_settings_v1(%L,false,%L)::text', a, 'admin_ui'));
  j := nl.step('andere', format('select public.unsubscribe_my_newsletter_v1(%L)::text', a))::jsonb;
  assert j->>'status' = 'unsubscribed', 'unsubscribe pending while off ' || j;
  assert (select token_hash is null from public.newsletter_subscribers where email = 'andere@example.invalid'), 'link withdrawn';
  perform nl.step('owner_a', format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'admin_ui'));
  -- Another restaurant's list is untouched.
  j := nl.step('konto', format('select public.unsubscribe_my_newsletter_v1(%L)::text', 'c4000000-0000-4000-8000-00000000000b'))::jsonb;
  assert j->>'status' = 'already_unsubscribed', 'other restaurant ' || j;
  raise notice 'PASS A-03 account unsubscribe: one click, logged with the account, link withdrawn, works while off';
end $$;

-- A-04 deleting the account later still works: the consent proof stays and only loses the account (on delete set null),
-- so a GDPR erasure or a dashboard delete of a customer who used the newsletter tab is not rolled back.
do $$ declare n int; begin
  select count(*) into n from public.newsletter_consent_events where source = 'account' and actor_user_id = 'c4000000-0000-4000-8000-000000000301';
  assert n >= 2, 'account events before delete ' || n;
  delete from auth.users where id = 'c4000000-0000-4000-8000-000000000301';
  assert not exists (select 1 from auth.users where id = 'c4000000-0000-4000-8000-000000000301'), 'user still there';
  assert (select count(*) from public.newsletter_consent_events e join public.newsletter_subscribers s on s.id = e.subscriber_id
    where s.email = 'konto@example.invalid' and e.source = 'account' and e.actor_user_id is null) = n, 'consent proof kept without the account';
  raise notice 'PASS A-04 deleting a customer account keeps its consent proof without the account';
end $$;
