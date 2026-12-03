-- Message language: SQL checks. Each block raises on failure and prints PASS on success. Blocks keep their effects
-- and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- L-00 grants: the resolver is service-role only, the self and member RPCs are for signed-in users, helpers are
-- internal; the settings table is readable (RLS) but never writable through the API; anon reaches nothing.
do $$ declare f text; p text; begin
  assert not has_function_privilege('anon','public.message_locale_for_v1(uuid,text)','execute'),'anon may resolve';
  assert not has_function_privilege('authenticated','public.message_locale_for_v1(uuid,text)','execute'),'authenticated may resolve';
  assert has_function_privilege('service_role','public.message_locale_for_v1(uuid,text)','execute'),'service_role may not resolve';
  foreach f in array array['public.get_my_message_locale_v1()','public.set_my_message_locale_v1(text,text)',
    'public.set_member_message_locale_v1(uuid,uuid,text,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.message_locale_code(text)','public.store_message_locale(uuid,text,uuid,text,jsonb)',
    'public.tenant_invitation_accept(text,uuid,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  assert not has_function_privilege('anon','public.manages_team_member(uuid)','execute'),'anon may execute manages_team_member';
  foreach p in array array['select','insert','update','delete','truncate'] loop
    assert not has_table_privilege('anon','public.user_message_settings',p),'anon may '||p||' user_message_settings';
    assert not has_table_privilege('anon','public.message_locales',p),'anon may '||p||' message_locales';
  end loop;
  foreach p in array array['insert','update','delete','truncate'] loop
    assert not has_table_privilege('authenticated','public.user_message_settings',p),'authenticated may '||p||' user_message_settings';
    assert not has_table_privilege('authenticated','public.message_locales',p),'authenticated may '||p||' message_locales';
  end loop;
  assert has_table_privilege('authenticated','public.user_message_settings','select'),'authenticated may not read user_message_settings';
  assert (select relrowsecurity from pg_class where oid = 'public.user_message_settings'::regclass), 'RLS off on user_message_settings';
  assert (select relrowsecurity from pg_class where oid = 'public.message_locales'::regclass), 'RLS off on message_locales';
  raise notice 'PASS L-00 grants: service-only resolver, member RPCs for self and team, no API writes, nothing for anon';
end $$;

-- L-01 offered languages and the German default: de, tr, ar, en in that order; nobody has a stored choice, so
-- everyone reads German and every restaurant address resolves to German. Invitations carry no language by default.
do $$ declare v jsonb; a constant text := 'e2000000-0000-4000-8000-00000000000a'; begin
  assert (select string_agg(code, ',' order by position) from public.message_locales) = 'de,tr,ar,en', 'offered languages';
  assert not exists (select 1 from public.user_message_settings), 'settings rows without a choice';
  v := ml.step('driver_a', 'select public.get_my_message_locale_v1()::text')::jsonb;
  assert v->>'locale' = 'de' and (v->>'isDefault')::boolean, 'default ' || v;
  assert v->'available' = '[{"code":"de","nativeName":"Deutsch"},{"code":"tr","nativeName":"Türkçe"},{"code":"ar","nativeName":"العربية"},{"code":"en","nativeName":"English"}]'::jsonb,
    'available ' || v;
  assert ml.step('anon', 'select public.get_my_message_locale_v1()::text') = 'ERR:42501', 'anon read a language';
  assert ml.resolve(a, 'owner-a@example.invalid') = 'de' and ml.resolve(a, 'info@example.invalid') = 'de' and ml.resolve(a, null) = 'de',
    'resolver without choices';
  assert (select column_default is null and is_nullable = 'YES' from information_schema.columns where table_schema = 'public'
    and table_name = 'tenant_invitations' and column_name = 'locale'), 'invitation language not nullable or has a default';
  raise notice 'PASS L-01 de, tr, ar, en offered; without a choice everyone and every address reads German';
end $$;

-- L-02 a person sets their own language: offered codes only (case and blanks ignored), a valid source, signed in.
-- The change is audited in every restaurant the person belongs to; setting the same language again is not.
do $$ declare v text; a constant uuid := 'e2000000-0000-4000-8000-00000000000a'; b constant uuid := 'e2000000-0000-4000-8000-00000000000b'; begin
  foreach v in array array['fr','tr-latn','de_DE','','x'] loop
    assert ml.set_my('shared', v) = 'ERR:22023:invalid_locale', 'unsupported language accepted: ' || v;
  end loop;
  assert ml.set_my('shared', null) = 'ERR:22023:invalid_locale', 'null language accepted';
  assert ml.set_my('shared', 'tr', 'browser') = 'ERR:22023', 'unknown source accepted';
  assert ml.set_my('anon', 'tr') = 'ERR:42501', 'anon set a language';
  assert not exists (select 1 from public.user_message_settings), 'refused calls stored a language';
  v := ml.set_my('shared', ' TR ', 'ai');
  assert v = 'tr', 'set ' || v;
  assert (select locale || '|' || updated_source || '|' || updated_by::text from public.user_message_settings where user_id = ml.uid('shared'))
    = 'tr|ai|' || ml.uid('shared'), 'stored row';
  v := ml.step('shared', 'select public.get_my_message_locale_v1()::text');
  assert (v::jsonb)->>'locale' = 'tr' and not ((v::jsonb)->>'isDefault')::boolean, 'read back ' || v;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and target = ml.uid('shared')::text
    and actor_user_id = ml.uid('shared') and source = 'ai' and previous->>'locale' = 'de' and next->>'locale' = 'tr'
    and ((tenant_id = a and actor_role = 'kitchen') or (tenant_id = b and actor_role = 'driver'))) = 2, 'not audited in both restaurants';
  assert ml.set_my('shared', 'tr') = 'tr', 'same language again';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'member.message_locale_changed') = 2, 'unchanged language audited';
  -- Someone without a restaurant can store a language; there is no restaurant to audit in.
  assert ml.set_my('guest', 'en') = 'en', 'guest';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'member.message_locale_changed') = 2, 'guest audited somewhere';
  raise notice 'PASS L-02 a person sets their own language (offered codes only), audited in each of their restaurants';
end $$;

-- L-03 owners and admins set a member's language in their active restaurant; admins never an owner's; other roles,
-- other restaurants and suspended restaurants cannot; the settings table cannot be written directly.
do $$ declare v text; a constant text := 'e2000000-0000-4000-8000-00000000000a'; b constant text := 'e2000000-0000-4000-8000-00000000000b'; begin
  foreach v in array array['staff_a','kitchen_a','driver_a','shared','owner_b','guest'] loop
    assert ml.set_member(v, a, 'driver_a', 'ar') = 'ERR:42501', v || ' set a language in A';
  end loop;
  assert ml.set_member('owner_b', b, 'driver_a', 'ar') = 'ERR:P0002', 'B set the language of A''s driver';
  assert ml.set_member('owner_a', a, 'driver_b', 'ar') = 'ERR:P0002', 'A set the language of B''s driver';
  assert ml.set_member('owner_a', a, 'guest', 'ar') = 'ERR:P0002', 'A set the language of a non-member';
  assert ml.set_member('owner_s', 'e2000000-0000-4000-8000-000000000005', 'kitchen_s', 'ar') = 'ERR:42501', 'suspended restaurant set a language';
  assert ml.set_member('admin_a', a, 'owner_a', 'ar') = 'ERR:42501:owner_role', 'admin set an owner''s language';
  assert ml.set_member('owner_a', a, 'driver_a', 'fr') = 'ERR:22023:invalid_locale', 'unsupported language accepted';
  assert ml.set_member('owner_a', a, 'driver_a', 'ar', 'browser') = 'ERR:22023', 'unknown source accepted';
  assert not exists (select 1 from public.user_message_settings where user_id in (ml.uid('driver_a'), ml.uid('owner_a'))), 'refused calls stored a language';
  assert ml.set_member('owner_a', a, 'driver_a', 'ar', 'ai') = 'ar', 'owner sets driver';
  assert ml.set_member('admin_a', a, 'kitchen_a', 'EN') = 'en', 'admin sets kitchen';
  assert ml.set_member('owner_a', a, 'owner2_a', 'tr') = 'tr', 'owner sets co-owner';
  assert ml.set_member('admin_a', a, 'admin_a', 'de') = 'de', 'admin sets own language through the team RPC';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and tenant_id = a::uuid
    and target = ml.uid('driver_a')::text and actor_user_id = ml.uid('owner_a') and actor_role = 'owner' and source = 'ai'
    and previous = jsonb_build_object('locale', 'de', 'email', 'driver-a@example.invalid')
    and next = jsonb_build_object('locale', 'ar', 'email', 'driver-a@example.invalid')), 'owner change not audited';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and tenant_id = a::uuid
    and target = ml.uid('kitchen_a')::text and actor_role = 'admin' and next->>'locale' = 'en'), 'admin change not audited';
  -- An explicit German choice is stored (so a later invitation cannot override it) but changes nothing to audit.
  assert (select updated_by from public.user_message_settings where user_id = ml.uid('admin_a')) = ml.uid('admin_a'), 'explicit German not stored';
  assert not exists (select 1 from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and target = ml.uid('admin_a')::text),
    'unchanged German audited';
  assert not exists (select 1 from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and tenant_id = b::uuid
    and target = ml.uid('driver_a')::text), 'audited in a restaurant the change was not made in';
  v := ml.step('owner_a', format($q$insert into public.user_message_settings(user_id, locale, updated_source) values (%L,'tr','api')$q$, ml.uid('staff_a')));
  assert v = 'ERR:42501', 'direct insert: ' || v;
  v := ml.step('driver_a', 'update public.user_message_settings set locale = ''de'' where user_id = auth.uid()');
  assert v = 'ERR:42501', 'direct update: ' || v;
  v := ml.step('driver_a', 'delete from public.user_message_settings where user_id = auth.uid()');
  assert v = 'ERR:42501', 'direct delete: ' || v;
  assert (select locale from public.user_message_settings where user_id = ml.uid('driver_a')) = 'ar', 'direct write changed the row';
  raise notice 'PASS L-03 owners/admins set members'' languages in their active restaurant (admins not an owner''s), audited there';
end $$;

-- L-04 reading the table (RLS): a person reads their own row; owners and admins read the rows of people in a
-- restaurant they manage (also through a second restaurant); nobody else's, and anon nothing.
-- Rows now: shared, guest, driver_a, kitchen_a, owner2_a, admin_a.
do $$ declare v text; begin
  assert ml.visible('driver_a') = ml.ids('driver_a'), 'driver sees ' || ml.visible('driver_a');
  assert ml.visible('staff_a') = '', 'staff without a row sees ' || ml.visible('staff_a');
  assert ml.visible('guest') = ml.ids('guest'), 'guest sees ' || ml.visible('guest');
  assert ml.visible('owner_a') = ml.ids('shared','driver_a','kitchen_a','owner2_a','admin_a'), 'owner A sees ' || ml.visible('owner_a');
  assert ml.visible('admin_a') = ml.ids('shared','driver_a','kitchen_a','owner2_a','admin_a'), 'admin A sees ' || ml.visible('admin_a');
  assert ml.visible('owner_b') = ml.ids('shared'), 'owner B sees ' || ml.visible('owner_b');
  assert ml.visible('shared') = ml.ids('shared'), 'shared sees ' || ml.visible('shared');
  assert ml.visible('owner_s') = '', 'owner S sees ' || ml.visible('owner_s');
  v := ml.step('anon', 'select count(*) from public.user_message_settings');
  assert v = 'ERR:42501', 'anon read the table: ' || v;
  raise notice 'PASS L-04 RLS: own row, and owners/admins only for people in a restaurant they manage';
end $$;

-- L-05 resolver order for a restaurant address: a member with that address (case and blanks ignored) gets their
-- language, also German when they chose none; otherwise the first owner by membership age; otherwise German.
do $$ declare a constant text := 'e2000000-0000-4000-8000-00000000000a'; b constant text := 'e2000000-0000-4000-8000-00000000000b';
  n constant text := 'e2000000-0000-4000-8000-00000000000e'; begin
  assert ml.resolve(a, ' kitchen-a@EXAMPLE.invalid ') = 'en', 'member address';
  assert ml.resolve(a, 'driver-a@example.invalid') = 'ar', 'driver address';
  assert ml.resolve(a, 'owner2-a@example.invalid') = 'tr', 'second owner address';
  -- First owner (owner_a) has no choice: German, although the co-owner reads Turkish.
  assert ml.resolve(a, 'info@restaurant-a.example.invalid') = 'de', 'unknown address uses the first owner';
  assert ml.resolve(a, null) = 'de', 'no address uses the first owner';
  assert ml.resolve(a, 'staff-a@example.invalid') = 'de', 'member without a choice is German, not the owner''s';
  assert ml.set_my('owner_a', 'ar') = 'ar', 'owner A chooses Arabic';
  assert ml.resolve(a, 'info@restaurant-a.example.invalid') = 'ar', 'unknown address follows the first owner';
  assert ml.resolve(a, 'staff-a@example.invalid') = 'de', 'member without a choice still German';
  -- An address of another restaurant's member is not a member of A: A's first owner decides.
  assert ml.resolve(a, 'owner-b@example.invalid') = 'ar', 'other restaurant''s owner address';
  assert ml.resolve(b, 'shared@example.invalid') = 'tr', 'shared member in B';
  assert ml.resolve(b, 'info@restaurant-b.example.invalid') = 'de', 'B''s owner has no choice';
  assert ml.resolve(n, 'owner-a@example.invalid') = 'de', 'restaurant without members';
  assert ml.resolve('e2000000-0000-4000-8000-0000000000ff', null) = 'de', 'unknown restaurant';
  assert ml.step('owner_a', format('select public.message_locale_for_v1(%L,null)', a)) = 'ERR:42501', 'member token resolved';
  raise notice 'PASS L-05 resolver: member with the address, else first owner, else German';
end $$;

-- L-06 invitations carry no language unless the inviter sets one. Accepting one with a language copies it to a
-- person who has no stored language and never overrides one; accepting one without stores nothing. The acceptance
-- audit records the copied language (null when nothing was copied).
create table ml.tokens(name text primary key, invitation uuid, token text);
do $$ declare r jsonb; v text; a constant text := 'e2000000-0000-4000-8000-00000000000a';
  b constant text := 'e2000000-0000-4000-8000-00000000000b'; cook constant uuid := 'e2000000-0000-4000-8000-000000000241'; begin
  -- New account: restaurant A invites without a language; accepting stores nothing and the person stays German.
  r := ml.step('service', format($q$select public.create_tenant_invitation_v1(%L,%L,'new.cook@example.invalid','kitchen','admin_ui')::text$q$, ml.uid('owner_a'), a))::jsonb;
  assert (select locale is null from public.tenant_invitations where id = (r->>'id')::uuid), 'new invitation has a language by default';
  insert into auth.users(id,email,created_at) values (cook,'new.cook@example.invalid',now());
  v := ml.step('service', format($q$select public.accept_tenant_invitation_for_user_v1(%L,%L,'admin_ui')->>'role'$q$, r->>'token', cook));
  assert v = 'kitchen', 'accept new account in A: ' || v;
  assert not exists (select 1 from public.user_message_settings where user_id = cook), 'invitation without a language stored one';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.accepted' and target = r->>'id'
    and next ? 'messageLocale' and next->'messageLocale' = 'null'::jsonb), 'acceptance audit without messageLocale null';
  assert ml.resolve(a, 'new.cook@example.invalid') = 'de', 'resolver after accept without a language';
  -- Restaurant B then invites the same person in Turkish (the invite form will set it; set directly here): copied.
  r := ml.step('service', format($q$select public.create_tenant_invitation_v1(%L,%L,'new.cook@example.invalid','driver','admin_ui')::text$q$, ml.uid('owner_b'), b))::jsonb;
  update public.tenant_invitations set locale = 'tr' where id = (r->>'id')::uuid;
  v := ml.step('service', format($q$select public.accept_tenant_invitation_for_user_v1(%L,%L,'admin_ui')->>'role'$q$, r->>'token', cook));
  assert v = 'driver', 'accept new account in B: ' || v;
  assert (select locale || '|' || updated_source from public.user_message_settings where user_id = cook) = 'tr|admin_ui', 'locale not copied';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.accepted' and target = r->>'id' and next->>'messageLocale' = 'tr'),
    'copied locale not audited';
  assert ml.resolve(a, 'new.cook@example.invalid') = 'tr' and ml.resolve(b, 'new.cook@example.invalid') = 'tr', 'resolver after accept';
  -- Existing account with its own choice (guest chose English): an Arabic invitation does not override it.
  r := ml.step('service', format($q$select public.create_tenant_invitation_v1(%L,%L,'guest@example.invalid','driver','admin_ui')::text$q$, ml.uid('owner_a'), a))::jsonb;
  update public.tenant_invitations set locale = 'ar' where id = (r->>'id')::uuid;
  v := ml.step('guest', format($q$select public.accept_tenant_invitation_v1(%L,'api')->>'role'$q$, r->>'token'));
  assert v = 'driver', 'accept existing account: ' || v;
  assert (select locale from public.user_message_settings where user_id = ml.uid('guest')) = 'en', 'invitation overrode a stored choice';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.accepted' and target = r->>'id'
    and next ? 'messageLocale' and next->'messageLocale' = 'null'::jsonb), 'acceptance audit without messageLocale null';
  -- Existing account without a choice and an invitation without a language: nothing stored, the default stays.
  r := ml.step('service', format($q$select public.create_tenant_invitation_v1(%L,%L,'invitee@example.invalid','staff','admin_ui')::text$q$, ml.uid('owner_a'), a))::jsonb;
  v := ml.step('invitee', format($q$select public.accept_tenant_invitation_v1(%L,'admin_ui')->>'alreadyMember'$q$, r->>'token'));
  assert v = 'false', 'accept invitee: ' || v;
  assert not exists (select 1 from public.user_message_settings where user_id = ml.uid('invitee')), 'invitation without a language stored one';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'invitation.accepted' and target = r->>'id'
    and next ? 'messageLocale' and next->'messageLocale' = 'null'::jsonb), 'invitee acceptance audit without messageLocale null';
  v := ml.step('invitee', 'select public.get_my_message_locale_v1()::text');
  assert (v::jsonb)->>'locale' = 'de' and ((v::jsonb)->>'isDefault')::boolean, 'invitee default ' || v;
  assert ml.resolve(a, 'invitee@example.invalid') = 'de', 'resolver for invitee';
  -- Only offered languages fit on an invitation.
  begin
    update public.tenant_invitations set locale = 'fr' where id = (r->>'id')::uuid;
    raise exception 'unsupported invitation language stored';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS L-06 an invitation''s language is copied unless the person has one; without a language nothing is stored';
end $$;

-- L-07 removing an account removes its language; an offered language in use cannot be removed.
do $$ begin
  delete from auth.users where id = 'e2000000-0000-4000-8000-000000000241';
  assert not exists (select 1 from public.user_message_settings where user_id = 'e2000000-0000-4000-8000-000000000241'), 'row kept after account deletion';
  begin
    delete from public.message_locales where code = 'ar';
    raise exception 'language in use was removed';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS L-07 account deletion removes the language; a language in use stays';
end $$;

-- L-08 the language is one per person, so a manager changes a member's language only when they manage every
-- restaurant the member belongs to (as owner where the member is an owner); the change is audited in each of them.
do $$ declare a constant uuid := 'e2000000-0000-4000-8000-00000000000a'; b constant uuid := 'e2000000-0000-4000-8000-00000000000b'; begin
  assert ml.set_member('admin_a', a::text, 'dual', 'ar') = 'ERR:42501:member_elsewhere', 'admin of A set the language of B''s owner';
  assert ml.set_member('owner_a', a::text, 'dual', 'ar') = 'ERR:42501:member_elsewhere', 'owner of only A set the language of B''s owner';
  assert ml.set_member('mixed', a::text, 'dual', 'ar') = 'ERR:42501:owner_role', 'admin of B set the language of B''s owner';
  assert ml.set_member('owner_a', a::text, 'shared', 'ar') = 'ERR:42501:member_elsewhere', 'owner of only A set the language of B''s driver';
  assert not exists (select 1 from public.user_message_settings where user_id = ml.uid('dual')), 'refused calls stored a language';
  assert ml.set_member('owner_ab', a::text, 'dual', 'tr', 'ai') = 'tr', 'owner of A and B sets the language';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'member.message_locale_changed' and target = ml.uid('dual')::text
    and actor_user_id = ml.uid('owner_ab') and actor_role = 'owner' and source = 'ai' and next->>'locale' = 'tr'
    and tenant_id in (a, b)) = 2, 'change not audited in both restaurants';
  assert ml.resolve(b::text, 'dual@example.invalid') = 'tr', 'resolver in B after the change';
  raise notice 'PASS L-08 a member''s language only by managers of all their restaurants, audited in each';
end $$;
