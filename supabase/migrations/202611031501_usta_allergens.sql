-- Usta im Sortiment: Allergene aus der Liste des Betriebs als Vorschlag (docs/USTA_SORTIMENT.md "Allergene aus deiner
-- Liste", docs/ALLERGENS.md). Owner's word of 03.11.2026: "nein er soll allergene selber anlegen können. aber nur wenn
-- wir sie ihm geben. ich hab z.b. eine liste ich gebe sie ihm ... die muss er dann anlegen". Builds on the proposal core
-- (202611022101, 202611030401, 202611030901, 202611031401, 202611031402): stored proposals, run only on the signed-in
-- person's click (owners and admins released for Sortiment), stale check against the before-value, audited with source
-- 'ai'. The checks and the accept of 202611031402 (costCents, the formula bundle) stay as they are; the functions here
-- add product.allergens in front of them.
--
-- New kind product.allergens {productId, letters, uncertain: [{letters, text}], sourceLine, legend, legendSource?, none?,
-- choice?}:
-- * letters: the letters as written in the list (traceability); legend {letter: allergen code}: what each of them
--   means. Letters are never stored as written: the declaration stores the allergen codes, and the shop shows its own
--   letters (food_allergens.label: A–H, L–P, R). Without legendSource the legend must be the owner's A–N in the order of
--   LMIV Annex II (A Gluten, B Krebstiere, C Eier, D Fisch, E Erdnüsse, F Soja, G Milch/Laktose, H Schalenfrüchte,
--   I Sellerie, J Senf, K Sesam, L Sulfite, M Lupine, N Weichtiere; agent_list_allergen_code): "I" is Sellerie, stored as
--   celery, shown in the shop as "L". legendSource: the person's own legend lines when the list came with one (read by
--   the Worker from the person's messages, allergenList.ts legendOf); every letter of the legend must stand in it.
-- * sourceLine: the line of the person's list, verbatim. The Worker reads the letters from it (packages/agents/src/
--   allergenList.ts), never from the model; agent_allergen_line_checked checks again here that the letters outside
--   brackets are exactly letters and the bracketed ones exactly uncertain: no letter that is not in the line, no letter
--   of the line left out, none the legend does not name (unknown_letter). A line without letters must say "keine".
-- * uncertain: a bracket with letters ("(K, falls mit Sesam)"). Accept refuses (allergens_open) until the person
--   decides on the card which of these letters count (p_allergen_choice {"include": [...]}); "Alle annehmen" in the
--   admin leaves such cards out.
-- * choice: "+ Soße nach Wahl" of the line, for the card: the chosen option brings its own allergens (its own line);
--   the product gets its own letters only.
-- * Refused when recording: an unknown or archived product, a menu (its allergens come from the chosen products), no
--   change (the declaration has exactly these allergens and nothing is uncertain).
-- * before {name, declaration}: the declaration as get_food_info_v1 shows it ({allergens, additives}) or null
--   (missing). Accept is stale (changed_since) when it changed meanwhile.
-- * Accept writes through set_product_food_info_v1(…, 'ai') as the caller (owners and admins of an active restaurant;
--   audited there as food_info.product_declared with source ai) with the allergens of the line and the additives the
--   product has (unchanged; none when it had no declaration). From then on the product counts as declared and can be
--   ordered (202610151432). The proposal itself is audited as agent_proposal.accepted with kind and sourceLine.
-- usta_allergen_read_v1: what the Worker reads under the caller's JWT next to the catalog (declaration per product and
-- the products its option groups offer: "Soße nach Wahl" whose sauces have no line yet). Never shown to the model.
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

alter table public.agent_proposals drop constraint agent_proposals_kind_check;
alter table public.agent_proposals add constraint agent_proposals_kind_check
  check (kind in ('category.create','product.create','product.update','product.listing','option_group.create','product.archive',
    'category.rename','category.reorder','category.archive','category.delete','product.allergens'));

-- ---------------------------------------------------------------------------------------------
-- The letters of the restaurant's list
-- ---------------------------------------------------------------------------------------------
-- The allergen code of a letter in the owner's legend (A–N), or null.
create function public.agent_list_allergen_code(p_letter text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p_letter when 'A' then 'gluten' when 'B' then 'crustaceans' when 'C' then 'eggs' when 'D' then 'fish'
    when 'E' then 'peanuts' when 'F' then 'soy' when 'G' then 'milk' when 'H' then 'nuts' when 'I' then 'celery'
    when 'J' then 'mustard' when 'K' then 'sesame' when 'L' then 'sulphites' when 'M' then 'lupin' when 'N' then 'molluscs' end $$;
revoke all on function public.agent_list_allergen_code(text) from public, anon, authenticated;

-- The letters of a text as allergenList.ts tokensOf reads them: a capital letter (optionally with up to two digits, "A1")
-- standing alone, not part of a word. Distinct, sorted.
create function public.agent_allergen_tokens(p_text text) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct m[1] order by m[1]), '{}')
  from regexp_matches(coalesce(p_text, ''), '(?:^|[^A-Za-z0-9À-ÖØ-öø-ÿĀ-ž])([A-Z])[0-9]{0,2}(?=$|[^A-Za-z0-9À-ÖØ-öø-ÿĀ-ž])', 'g') m $$;
revoke all on function public.agent_allergen_tokens(text) from public, anon, authenticated;

-- Checks a proposal against its source line; raises 22023 with the hint invalid_allergen_line (no "name: letters"
-- line), unknown_letter (a letter that is not one of p_known, the legend's) or letters_not_in_line (the letters differ
-- from the line's). The
-- allergen part is the text after the first cell of a table row (| or tab) or after the first ":" / " – "; a "+" with a
-- word ("+ Soße nach Wahl") ends it; brackets are the uncertain part.
create function public.agent_allergen_line_checked(p_line text, p_letters text[], p_uncertain text[], p_none boolean, p_known text[]) returns void
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_body text; v_part text; v_inner text; v_outer text; v_out text[]; v_in text[]; begin
  if p_line is null or length(p_line) not between 3 and 300 or p_line ~ '[\r\n]' then
    raise exception 'Invalid line' using errcode = '22023', hint = 'invalid_allergen_line';
  end if;
  v_body := btrim(regexp_replace(regexp_replace(p_line, '^\s*(?:[-•*·]|[0-9]{1,3}[.)])\s+', ''), '^\|+|\|+$', '', 'g'));
  if v_body ~ '[|\t]' then
    v_part := substring(v_body from position(substring(v_body from '[|\t]') in v_body) + 1);
  else
    v_part := (regexp_match(v_body, '^(.+?)(?:\s*:\s*|\s+[–—-]\s+)(.*)$'))[2];
  end if;
  if v_part is null then raise exception 'Invalid line' using errcode = '22023', hint = 'invalid_allergen_line'; end if;
  v_part := regexp_replace(v_part, '\+\s*[A-Za-zÄÖÜäöüß]{2,}.*$', '');
  v_inner := (select string_agg(m[1], ' , ') from regexp_matches(v_part, '\(([^()]*)\)', 'g') m);
  v_outer := regexp_replace(v_part, '\([^()]*\)', ' , ', 'g');
  v_out := public.agent_allergen_tokens(v_outer);
  v_in := array(select x from unnest(public.agent_allergen_tokens(v_inner)) x where not x = any(v_out) order by x);
  if exists (select 1 from unnest(v_out || v_in) x where not x = any(coalesce(p_known, '{}'))) then
    raise exception 'Unknown letter' using errcode = '22023', hint = 'unknown_letter';
  end if;
  if array(select distinct x from unnest(coalesce(p_letters, '{}')) x order by x) is distinct from v_out
     or array(select distinct x from unnest(coalesce(p_uncertain, '{}')) x order by x) is distinct from v_in then
    raise exception 'Letters differ from the line' using errcode = '22023', hint = 'letters_not_in_line';
  end if;
  if cardinality(v_out) + cardinality(v_in) = 0 and not (coalesce(p_none, false)
      and v_outer ~* '(^|[\s,;])(keine|ohne|kein allergen|-|–|—)([\s,;.]|$)') then
    raise exception 'No letters in the line' using errcode = '22023', hint = 'letters_not_in_line';
  end if;
  if coalesce(p_none, false) and cardinality(v_out) + cardinality(v_in) > 0 then
    raise exception 'Letters differ from the line' using errcode = '22023', hint = 'letters_not_in_line';
  end if;
end $$;
revoke all on function public.agent_allergen_line_checked(text, text[], text[], boolean, text[]) from public, anon, authenticated;

-- The declaration of a product as the card and the stale check compare it: {allergens, additives} or null.
create function public.agent_product_declaration(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.food_declaration_json(d.id) - 'declaredAt' from public.food_declarations d
  where d.tenant_id = p_tenant_id and d.product_id = p_product_id $$;
revoke all on function public.agent_product_declaration(uuid, uuid) from public, anon, authenticated;
-- The accept runs as the caller; only owners and admins of the restaurant get an answer.
create function public.agent_product_declaration_for(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.has_tenant_role(p_tenant_id, '{owner,admin}') then public.agent_product_declaration(p_tenant_id, p_product_id) end $$;
revoke all on function public.agent_product_declaration_for(uuid, uuid) from public, anon;
grant execute on function public.agent_product_declaration_for(uuid, uuid) to authenticated;

-- One product.allergens proposal checked against the catalog; returns the row to store or raises 22023 with a hint.
create function public.agent_allergen_proposal_checked(p_tenant_id uuid, p_proposal jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); prod public.products; v_line text; v_letters text[]; v_open text[] := '{}';
  v_uncertain jsonb := '[]'::jsonb; v_seg jsonb; v_seg_letters text[]; v_text text; v_choice text; v_none boolean; v_decl jsonb; v_codes text[];
  v_legend jsonb; v_source text; v_key text; begin
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'letters') is distinct from 'array' or jsonb_typeof(p->'sourceLine') is distinct from 'string'
     or coalesce(jsonb_typeof(p->'uncertain'), 'array') <> 'array' or coalesce(jsonb_typeof(p->'none'), 'boolean') <> 'boolean'
     or coalesce(jsonb_typeof(p->'choice'), 'string') <> 'string' or jsonb_typeof(p->'legend') is distinct from 'object'
     or coalesce(jsonb_typeof(p->'legendSource'), 'string') <> 'string'
     or exists (select 1 from jsonb_object_keys(p) k where k not in ('productId', 'letters', 'uncertain', 'sourceLine', 'legend', 'legendSource', 'none', 'choice'))
     or exists (select 1 from jsonb_array_elements(p->'letters') e where jsonb_typeof(e) <> 'string') then
    raise exception 'Invalid payload' using errcode = '22023', hint = 'invalid_proposal';
  end if;
  begin
    select * into prod from public.products x where x.tenant_id = p_tenant_id and x.id = (p->>'productId')::uuid;
  exception when invalid_text_representation then prod := null;
  end;
  if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
  if prod.archived_at is not null then raise exception 'Archived' using errcode = '22023', hint = 'product_archived'; end if;
  if exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = prod.id) then
    raise exception 'A menu needs no declaration' using errcode = '22023', hint = 'menu_product';
  end if;
  v_line := p->>'sourceLine';
  v_letters := array(select distinct e from jsonb_array_elements_text(p->'letters') e order by e);
  for v_seg in select value from jsonb_array_elements(coalesce(p->'uncertain', '[]'::jsonb)) loop
    if jsonb_typeof(v_seg) is distinct from 'object' or jsonb_typeof(v_seg->'letters') is distinct from 'array' or jsonb_typeof(v_seg->'text') is distinct from 'string'
       or jsonb_array_length(v_seg->'letters') = 0 or exists (select 1 from jsonb_array_elements(v_seg->'letters') e where jsonb_typeof(e) <> 'string') then
      raise exception 'Invalid payload' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    v_text := v_seg->>'text';
    v_seg_letters := array(select distinct e from jsonb_array_elements_text(v_seg->'letters') e order by e);
    -- The bracket as written in the line, holding its letters.
    if length(v_text) not between 3 and 160 or position(v_text in v_line) = 0
       or not (v_seg_letters <@ public.agent_allergen_tokens(v_text)) or v_seg_letters && v_open then
      raise exception 'Uncertain part not in the line' using errcode = '22023', hint = 'letters_not_in_line';
    end if;
    v_open := v_open || v_seg_letters;
    v_uncertain := v_uncertain || jsonb_build_array(jsonb_build_object('letters', to_jsonb(v_seg_letters), 'text', v_text));
  end loop;
  v_none := coalesce((p->>'none')::boolean, false);
  -- The legend: exactly the letters of the proposal, each to an allergen code; the owner's A–N unless the person's own
  -- legend lines come along, which must name every letter.
  v_legend := p->'legend';
  v_source := nullif(btrim(coalesce(p->>'legendSource', '')), '');
  -- The line first: a letter the legend does not name is unknown_letter.
  perform public.agent_allergen_line_checked(v_line, v_letters, v_open, v_none,
    case when v_source is null then array['A','B','C','D','E','F','G','H','I','J','K','L','M','N'] else array(select jsonb_object_keys(v_legend)) end);
  if array(select k from jsonb_object_keys(v_legend) k order by k) is distinct from array(select distinct x from unnest(v_letters || v_open) x order by x)
     or exists (select 1 from jsonb_each(v_legend) e where jsonb_typeof(e.value) <> 'string' or not public.food_allergen_codes_valid(array[e.value #>> '{}']))
     or (v_source is not null and length(v_source) > 2000) then
    raise exception 'Invalid legend' using errcode = '22023', hint = 'invalid_legend';
  end if;
  for v_key in select jsonb_object_keys(v_legend) loop
    if (v_source is null and public.agent_list_allergen_code(v_key) is distinct from v_legend->>v_key)
       or (v_source is not null and not v_key = any(public.agent_allergen_tokens(v_source))) then
      raise exception 'Invalid legend' using errcode = '22023', hint = 'invalid_legend';
    end if;
  end loop;

  v_choice := nullif(btrim(coalesce(p->>'choice', '')), '');
  if v_choice is not null and (length(v_choice) > 80 or position(v_choice in v_line) = 0) then
    raise exception 'Choice not in the line' using errcode = '22023', hint = 'invalid_proposal';
  end if;
  v_decl := public.agent_product_declaration(p_tenant_id, prod.id);
  v_codes := array(select distinct v_legend->>x from unnest(v_letters) x order by 1);
  if cardinality(v_open) = 0 and v_decl is not null
     and array(select e from jsonb_array_elements_text(v_decl->'allergens') e order by 1) = v_codes then
    raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change';
  end if;
  return jsonb_build_object('kind', 'product.allergens', 'target', prod.id,
    'before', jsonb_build_object('name', prod.name, 'declaration', v_decl),
    'payload', jsonb_strip_nulls(jsonb_build_object('productId', prod.id, 'letters', to_jsonb(v_letters), 'uncertain', v_uncertain,
      'sourceLine', v_line, 'legend', v_legend, 'legendSource', v_source, 'none', case when v_none then true end, 'choice', v_choice)));
end $$;
revoke all on function public.agent_allergen_proposal_checked(uuid, jsonb) from public, anon, authenticated;

-- One proposal checked: the checks of 202611031402 (every kind, the formula bundle) stay as they are under their own
-- name (agent_proposal_bundle_checked); product.allergens is checked here.
alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_bundle_checked;
revoke all on function public.agent_proposal_bundle_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;
create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_proposal->>'kind' = 'product.allergens' then return public.agent_allergen_proposal_checked(p_tenant_id, p_proposal); end if;
  return public.agent_proposal_bundle_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- Closes an opened proposal (202611030901); product.allergens is audited as agent_proposal.accepted with its kind (the
-- declaration itself by set_product_food_info_v1, food_info.product_declared, source ai).
create or replace function public.agent_proposal_settle(p_tenant_id uuid, p_proposal_id uuid, p_status text, p_target text,
  p_previous jsonb, p_next jsonb, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.agent_proposals; v_role public.user_role; begin
  if auth.uid() is null or coalesce(current_setting('koefteman.agent_proposal_open', true), '') <> p_proposal_id::text || ':' || auth.uid()::text then
    raise exception 'Proposal not opened' using errcode = '42501', hint = 'not_opened';
  end if;
  perform set_config('koefteman.agent_proposal_open', '', true);
  if p_status not in ('accepted', 'stale') then raise exception 'Invalid status' using errcode = '22023'; end if;
  v_role := public.tenant_member_role(p_tenant_id);
  update public.agent_proposals set status = p_status, decided_by = auth.uid(), decided_role = v_role, decided_at = now(), result = p_result
    where id = p_proposal_id and tenant_id = p_tenant_id and status = 'proposed' returning * into v;
  if v.id is null then raise exception 'Proposal not open' using errcode = '42501', hint = 'not_opened'; end if;
  if p_status = 'accepted' then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, 'ai',
      case v.kind when 'category.create' then 'category.created' when 'product.create' then 'product.created'
        when 'product.update' then 'product.updated' when 'product.listing' then 'product.listing_changed'
        when 'category.rename' then 'category.renamed' when 'category.reorder' then 'category.reordered'
        when 'category.archive' then 'category.archived' when 'category.delete' then 'category.deleted'
        else 'agent_proposal.accepted' end,
      p_target, p_previous, coalesce(p_next, '{}'::jsonb) || jsonb_build_object('proposalId', v.id)
        || case when v.kind in ('option_group.create', 'product.archive', 'product.allergens') then jsonb_build_object('kind', v.kind) else '{}'::jsonb end);
  end if;
  return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', v.status = 'accepted', 'result', v.result);
end $$;
revoke all on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Annehmen": accept_agent_proposal_v1 of 202611031402 as it is (costCents of 202611031401 through
-- agent_accept_proposal_steps, the formula bundle as a whole), plus product.allergens and p_allergen_choice. SECURITY
-- INVOKER as before: every write runs as the caller, as by hand. The other kinds are unchanged.
-- ---------------------------------------------------------------------------------------------
drop function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb);
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null, p_allergen_choice jsonb default null) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_res jsonb; v_cur integer; v_tax numeric; v_base integer; v_group uuid; v_item jsonb;
  cur record; v_open text[]; v_include text[]; v_decl jsonb; v_codes text[]; begin
  if p_allergen_choice is not null and (jsonb_typeof(p_allergen_choice) is distinct from 'object' or jsonb_typeof(p_allergen_choice->'include') is distinct from 'array'
      or exists (select 1 from jsonb_array_elements(p_allergen_choice->'include') e where jsonb_typeof(e) <> 'string')) then
    raise exception 'Invalid choice' using errcode = '22023', hint = 'invalid_allergen_choice';
  end if;
  perform set_config('koefteman.agent_accept', p_proposal_id::text, true);
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  p := o->'payload'; b := o->'before';
  if o->>'kind' = 'product.allergens' then
    -- The bracketed letters count only as the person decided on the card; without that decision nothing runs.
    v_open := array(select e from jsonb_array_elements(coalesce(p->'uncertain', '[]'::jsonb)) s(v), jsonb_array_elements_text(s.v->'letters') e);
    v_include := array(select distinct e from jsonb_array_elements_text(coalesce(p_allergen_choice->'include', '[]'::jsonb)) e);
    if cardinality(v_open) > 0 and p_allergen_choice is null then
      raise exception 'Decide on the uncertain allergens first' using errcode = '22023', hint = 'allergens_open';
    end if;
    if not (v_include <@ v_open) then raise exception 'Invalid choice' using errcode = '22023', hint = 'invalid_allergen_choice'; end if;
    -- The product audit trigger (202611030102) records the catalog writes of this accept with source ai.
    perform set_config('koefteman.audit_source', 'ai', true);
    select x.id, x.name, x.archived_at is not null as archived into cur from public.products x
      where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    v_decl := public.agent_product_declaration_for(p_tenant_id, cur.id);
    if cur.id is null or cur.archived or v_decl is distinct from nullif(b->'declaration', 'null'::jsonb) then
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', coalesce(o->>'targetId', ''), null, null,
        jsonb_build_object('reason', case when cur.id is null then 'product_missing' else 'changed_since' end));
    end if;
    -- By meaning: each letter through the legend of the proposal (never the letter as written).
    v_codes := array(select distinct p->'legend'->>x from (select jsonb_array_elements_text(p->'letters') x
      union select unnest(v_include)) l order by 1);
    -- As "Allergene & Zusatzstoffe" in the product (set_product_food_info_v1, source ai): the allergens of the line,
    -- the product's additives as they are.
    perform public.set_product_food_info_v1(p_tenant_id, cur.id,
      jsonb_build_object('allergens', to_jsonb(v_codes), 'additives', coalesce(v_decl->'additives', '[]'::jsonb)), 'ai');
    return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
      jsonb_build_object('name', cur.name, 'declaration', v_decl),
      jsonb_build_object('name', cur.name, 'allergens', to_jsonb(v_codes), 'sourceLine', p->>'sourceLine', 'includedUncertain', to_jsonb(v_include)),
      jsonb_build_object('allergens', to_jsonb(v_codes)));
  end if;
  if o->>'kind' = 'option_group.create' and p ? 'basePriceCents' then
    v_base := (p->>'basePriceCents')::integer;
    select coalesce(x.selling_price_gross_cents, x.price_cents), x.tax_rate into v_cur, v_tax from public.products x
      where x.tenant_id = p_tenant_id and x.id = (p->'productIds'->>0)::uuid for update;
    if v_cur is not null and v_cur <> v_base then
      if v_cur is distinct from (b->>'priceCents')::integer then
        return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', '', null, null, jsonb_build_object('reason', 'changed_since'));
      end if;
      if (p->>'baseFromFormula') is distinct from 'true' then
        raise exception 'Accept the product first' using errcode = '22023', hint = 'base_pending';
      end if;
    end if;
    v_res := public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
    if v_res->>'status' = 'accepted' and v_cur <> v_base then
      -- As the editor: gross is the price; net from the product's VAT rate.
      update public.products set price_cents = v_base, selling_price_gross_cents = v_base, selling_price_net_cents = round(v_base / (1 + v_tax / 100))
        where tenant_id = p_tenant_id and id = (p->'productIds'->>0)::uuid;
    end if;
    return v_res;
  end if;
  if o->>'kind' = 'product.update' and p->'changes' ? 'sizes' then
    select g.id into v_group from public.product_option_groups g
      join public.product_option_group_products gp on gp.group_id = g.id and gp.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.kind = 'options' and lower(g.name) = lower(p->'changes'->'sizes'->>'group')
        and gp.product_id = (o->>'targetId')::uuid limit 1;
    if v_group is null then raise exception 'Accept the sizes first' using errcode = '22023', hint = 'sizes_pending'; end if;
    v_res := public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
    if v_res->>'status' = 'accepted' then
      v_base := (p->'changes'->>'priceCents')::integer;
      for v_item in select value from jsonb_array_elements(p->'changes'->'sizes'->'items') loop
        update public.product_option_group_items i set price_override_cents = greatest((v_item->>'priceCents')::integer - v_base, 0)
          from public.products x
          where i.tenant_id = p_tenant_id and i.group_id = v_group and x.tenant_id = p_tenant_id and x.id = i.linked_product_id
            and lower(x.name) = lower(v_item->>'name');
      end loop;
    end if;
    return v_res;
  end if;
  return public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; costCents: the net purchase price; a formula bundle (changes.sizes, basePriceCents) as a whole; p_allergen_choice: {"include": [letters]} the uncertain allergens of a list line that count.';

-- ---------------------------------------------------------------------------------------------
-- What the Worker reads next to the catalog for an allergen list (never shown to the model)
-- ---------------------------------------------------------------------------------------------
-- Per product: its declaration ({allergens, additives} or null) and the products its active option groups offer
-- (linked items), for "+ Soße nach Wahl". Owners and admins released for Sortiment (usta_sortiment_role).
create function public.usta_allergen_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); begin
  return jsonb_build_object('products', coalesce((select jsonb_agg(jsonb_build_object('id', x.id,
      'declaration', public.agent_product_declaration(p_tenant_id, x.id),
      'options', coalesce((select jsonb_agg(distinct i.linked_product_id) from public.product_option_group_products gp
        join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = p_tenant_id and g.is_active and g.kind = 'options'
        join public.product_option_group_items i on i.group_id = g.id and i.tenant_id = p_tenant_id and i.is_active and i.linked_product_id is not null
        where gp.tenant_id = p_tenant_id and gp.product_id = x.id), '[]'::jsonb)) order by x.sort_order, x.name)
    from public.products x where x.tenant_id = p_tenant_id and x.archived_at is null), '[]'::jsonb));
end $$;
revoke all on function public.usta_allergen_read_v1(uuid) from public, anon;
grant execute on function public.usta_allergen_read_v1(uuid) to authenticated;
