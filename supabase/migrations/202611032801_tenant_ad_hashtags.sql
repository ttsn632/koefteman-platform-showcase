-- Werbemittel texts (docs/WERBETEXTE.md, apps/admin/src/adCopy.ts): the hashtags a business puts under the TikTok
-- caption and the Instagram/Facebook post of its ad pack.
--
--   tenants.ad_hashtags   the list in order, e.g. {#köfteman,#köfte}; null = the default of the business (its name as
--                         one tag, computed in adCopy.ts), {} = no hashtags. At most 30 tags (Instagram), each "#" plus
--                         1-49 letters (umlauts too), digits or "_", in NFC, no tag twice ignoring case.
--
-- Owners and admins edit it in Einstellungen -> Werbetexte through the existing tenants update policy
-- (tenants_update_manager: owners and admins of an active business); the shop does not use it. Köfteman starts with
-- the owner's list (04.11.2026); every other business with the default.

create function public.ad_hashtags_valid(p_tags text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_tags is null or (
    coalesce(array_ndims(p_tags), 1) = 1
    and cardinality(p_tags) <= 30
    and array_position(p_tags, null) is null
    and not exists (select 1 from unnest(p_tags) t where not (t ~ '^#[[:alnum:]_]{1,49}$' and t is nfc normalized))
    and (select count(distinct lower(t)) from unnest(p_tags) t) = cardinality(p_tags));
$$;
-- Members write the column directly (the check runs as them), so they execute it; guests do not.
revoke all on function public.ad_hashtags_valid(text[]) from public, anon;
grant execute on function public.ad_hashtags_valid(text[]) to authenticated, service_role;

alter table public.tenants
  add column if not exists ad_hashtags text[],
  add constraint tenants_ad_hashtags_check check (public.ad_hashtags_valid(ad_hashtags));
comment on column public.tenants.ad_hashtags is
  'Hashtags of the ad pack texts (adCopy.ts); null = the business name as one tag, {} = none. Owners and admins edit it.';

grant update (ad_hashtags) on public.tenants to authenticated;

update public.tenants set ad_hashtags = array['#köfteman', '#köfte', '#menü', '#badnauheim']
where slug = 'koefteman' and ad_hashtags is null;
