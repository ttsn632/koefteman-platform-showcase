-- Ad hashtag SQL checks (202611032801, docs/WERBETEXTE.md). Each block raises on failure and prints PASS on success.
-- Users: Köfteman owner …a1, admin …a2, staff …a3, kitchen …a4; Roma admin …b1; owner …c1 of the suspended business.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- H-01 the column, its check and the start values: Köfteman has the owner's list, every other business none (the default).
do $$ begin
  assert (select data_type = 'ARRAY' and is_nullable = 'YES' and column_default is null from information_schema.columns
    where table_schema = 'public' and table_name = 'tenants' and column_name = 'ad_hashtags'), 'column';
  assert exists (select 1 from pg_constraint where conname = 'tenants_ad_hashtags_check' and conrelid = 'public.tenants'::regclass), 'check';
  assert ah.stored('a4000000-0000-4000-8000-000000000001') = '{#köfteman,#köfte,#menü,#badnauheim}', 'Köfteman ' || ah.stored('a4000000-0000-4000-8000-000000000001');
  assert (select bool_and(t is nfc normalized) from public.tenants, unnest(ad_hashtags) t where slug = 'koefteman'), 'Köfteman list not NFC';
  assert ah.stored('a4000000-0000-4000-8000-000000000002') = 'null', 'Roma has a list';
  assert ah.stored('a4000000-0000-4000-8000-000000000003') = 'null', 'a business created later has a list';
  raise notice 'PASS H-01 tenants.ad_hashtags: Köfteman starts with #köfteman #köfte #menü #badnauheim, others with the default';
end $$;

-- H-02 the check: at most 30 tags, each "#" plus 1-49 letters (umlauts), digits or "_", NFC, none twice ignoring case.
do $$ begin
  assert ah.accepts(null) and ah.accepts('{}') and ah.accepts('{#köfte,#Menü_2026,#ÄÖÜß}'), 'valid lists refused';
  assert ah.accepts(array['#' || repeat('x', 49)]), '49 characters refused';
  assert ah.accepts(array(select '#t' || g from generate_series(1, 30) g)), '30 tags refused';
  assert not ah.accepts(array(select '#t' || g from generate_series(1, 31) g)), '31 tags';
  assert not ah.accepts(array['#' || repeat('x', 50)]), '50 characters after #';
  assert not ah.accepts('{köfte}'), 'without #';
  assert not ah.accepts('{#}'), 'only #';
  assert not ah.accepts('{#bad-nauheim}'), 'hyphen';
  assert not ah.accepts(array['#köfte menü']), 'space';
  assert not ah.accepts('{##köfte}'), 'double #';
  assert not ah.accepts('{#köfte,#Köfte}'), 'duplicate ignoring case';
  assert not ah.accepts(array['#ko' || chr(776) || 'fte']), 'decomposed umlaut';
  assert not ah.accepts(array['#köfte', null]), 'null element';
  assert not ah.accepts('{{#a,#b},{#c,#d}}'), 'two dimensions';
  raise notice 'PASS H-02 check: <= 30 tags of # + 1-49 letters/digits/_, NFC, no duplicates ignoring case';
end $$;

-- H-03 owners and admins of an active business write the list directly (the update the admin sends); null returns to
-- the default, {} means none.
do $$ declare k uuid := 'a4000000-0000-4000-8000-000000000001'; begin
  assert ah.save('a4000000-0000-4000-8000-0000000000a1', k, '{#köfteman,#grill}') = '{#köfteman,#grill}', 'owner';
  assert ah.save('a4000000-0000-4000-8000-0000000000a2', k, '{}') = '{}', 'admin empty list';
  assert ah.save('a4000000-0000-4000-8000-0000000000a2', k, null) = 'null', 'admin back to the default';
  assert ah.save('a4000000-0000-4000-8000-0000000000a1', k, '{#bad-nauheim}') = 'ERR:23514', 'owner stored an invalid tag';
  assert ah.save('a4000000-0000-4000-8000-0000000000a1', k, '{#köfteman,#köfte,#menü,#badnauheim}') = '{#köfteman,#köfte,#menü,#badnauheim}', 'owner restores';
  raise notice 'PASS H-03 owners and admins save, reset and clear the list; the check refuses an invalid tag for them too';
end $$;

-- H-04 nobody else writes it: staff and kitchen (RLS filters the row), the admin of another business, the owner of a
-- suspended business, guests. Members still read it; the check helper is closed to guests.
do $$ declare k uuid := 'a4000000-0000-4000-8000-000000000001'; before text := ah.stored('a4000000-0000-4000-8000-000000000001'); guest text; begin
  assert ah.save('a4000000-0000-4000-8000-0000000000a3', k, '{#staff}') = '', 'staff';
  assert ah.save('a4000000-0000-4000-8000-0000000000a4', k, '{#kitchen}') = '', 'kitchen';
  assert ah.save('a4000000-0000-4000-8000-0000000000b1', k, '{#roma}') = '', 'admin of another business';
  assert ah.save('a4000000-0000-4000-8000-0000000000c1', 'a4000000-0000-4000-8000-000000000003', '{#gesperrt}') = '', 'suspended owner';
  -- Guests keep the table-wide update grant of the first migrations; tenants_update_manager gives them no row.
  guest := ah.save(null, k, '{#gast}');
  assert guest = '' or guest like 'ERR:%', 'guest ' || guest;
  assert ah.stored(k) = before and ah.stored('a4000000-0000-4000-8000-000000000003') = 'null', 'a list changed';
  assert ah.step('a4000000-0000-4000-8000-0000000000a3', format('select ad_hashtags::text from public.tenants where id = %L', k)) = before, 'staff cannot read it';
  assert not has_function_privilege('anon', 'public.ad_hashtags_valid(text[])', 'execute'), 'guests may execute the check';
  assert has_function_privilege('authenticated', 'public.ad_hashtags_valid(text[])', 'execute'), 'members may not execute the check';
  assert has_column_privilege('authenticated', 'public.tenants', 'ad_hashtags', 'update'), 'no column grant';
  raise notice 'PASS H-04 staff, kitchen, other businesses, suspended businesses and guests cannot change the list';
end $$;
