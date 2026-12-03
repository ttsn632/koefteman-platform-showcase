-- Usta in Sortiment: a description the person wrote that seems to carry allergen information (docs/USTA_SORTIMENT.md
-- "Nie erfunden"; owner's word of 03.11.2026: never cut it silently, let the person choose). The proposal keeps the full
-- text; a new or changed product may carry allergenHint {short?} next to it:
-- * allergenHint {}: the card says "Beschreibung enthält evtl. Allergenangaben – Allergene gehören in die Allergen-Liste",
--   the text is taken over as it is.
-- * allergenHint {short}: the same, plus "Ohne den markierten Teil übernehmen" with short as the text. short must be the
--   checked description with exactly one contiguous part cut out (nothing else changed, no claim word, a letter left);
--   any other short is dropped here (the proposal stays, with the full text only).
-- accept_agent_proposal_v1 gets p_short_description: true takes short as the product's description, in the same
-- transaction as the accept. The checks and the accept of 202611031501 stay as they are under their own names; their
-- description check (agent_text_has_claim) lets allergen words through (below).

-- The claim check of every description (and VAT note) stored for Usta: only "vegetarisch"/"vegan" (owner's word of
-- 03.11.2026, option a); everything else the person wrote stays as written ("Kaffee ohne Milch", "glutenfrei", allergen
-- words), an allergen statement gets the choice above. Same meaning as DESCRIPTION_CLAIM in
-- packages/agents/src/catalogText.ts.
create or replace function public.agent_text_has_claim(p_text text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_text, '') ~* '(vegan|vegetarisch)' $$;
revoke all on function public.agent_text_has_claim(text) from public, anon, authenticated;

alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_allergens_checked;
revoke all on function public.agent_proposal_allergens_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_hint jsonb; v_out jsonb;
  v_full text; v_short text; n integer; m integer; v_pre integer := 0; v_suf integer := 0; begin
  if k not in ('product.create', 'product.update') or jsonb_typeof(p) is distinct from 'object' or not (p ? 'allergenHint') then
    return public.agent_proposal_allergens_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
  end if;
  v_hint := p->'allergenHint';
  v_out := public.agent_proposal_allergens_checked(p_tenant_id, jsonb_set(p_proposal, '{payload}', p - 'allergenHint'),
    p_categories, p_products, p_restored, p_leaving);
  v_full := case when k = 'product.create' then v_out->'payload'->>'description' else v_out->'payload'->'changes'->>'description' end;
  if v_full is null or jsonb_typeof(v_hint) is distinct from 'object' then return v_out; end if;
  v_short := case when jsonb_typeof(v_hint->'short') = 'string' then v_hint->>'short' end;
  if v_short is not null then
    n := length(v_full); m := length(v_short);
    if m = 0 or m >= n or v_short <> btrim(v_short) or v_short !~ '[[:alpha:]]' or public.agent_text_has_claim(v_short) then
      v_short := null;
    else
      while v_pre < m and substr(v_full, v_pre + 1, 1) = substr(v_short, v_pre + 1, 1) loop v_pre := v_pre + 1; end loop;
      while v_suf < m - v_pre and substr(v_full, n - v_suf, 1) = substr(v_short, m - v_suf, 1) loop v_suf := v_suf + 1; end loop;
      if v_pre + v_suf <> m then v_short := null; end if;
    end if;
  end if;
  return jsonb_set(v_out, '{payload,allergenHint}', case when v_short is null then '{}'::jsonb else jsonb_build_object('short', v_short) end);
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- The shortened description of a proposal becomes its description, only inside accept_agent_proposal_v1 with
-- p_short_description (koefteman.agent_short_description), for an open proposal of the caller's restaurant.
create function public.agent_proposal_take_short_description(p_tenant_id uuid, p_proposal_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.agent_proposals; v_short text; begin
  if coalesce(current_setting('koefteman.agent_short_description', true), '') <> p_proposal_id::text then
    raise exception 'Accept through accept_agent_proposal_v1' using errcode = '42501', hint = 'forbidden';
  end if;
  perform set_config('koefteman.agent_short_description', '', true);
  perform public.usta_sortiment_role(p_tenant_id);
  select * into v from public.agent_proposals where id = p_proposal_id and tenant_id = p_tenant_id for update;
  if v.id is null or v.status <> 'proposed' then return; end if;
  v_short := v.payload->'allergenHint'->>'short';
  if v_short is null then raise exception 'No shortened description' using errcode = '22023', hint = 'invalid_description_choice'; end if;
  update public.agent_proposals set payload = case when v.kind = 'product.create' then jsonb_set(v.payload, '{description}', to_jsonb(v_short))
      else jsonb_set(v.payload, '{changes,description}', to_jsonb(v_short)) end
    where id = v.id;
end $$;
revoke all on function public.agent_proposal_take_short_description(uuid, uuid) from public, anon;
grant execute on function public.agent_proposal_take_short_description(uuid, uuid) to authenticated;

alter function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb) rename to agent_accept_proposal_allergens;
comment on function public.agent_accept_proposal_allergens(uuid, uuid, numeric, jsonb, jsonb) is
  'The accept of 202611031501, run by accept_agent_proposal_v1 (which adds the shortened description of 202611031901).';

-- "Annehmen": as 202611031501, plus p_short_description (the person's choice "Ohne den markierten Teil übernehmen").
-- SECURITY INVOKER as before: every catalog write runs as the caller.
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null, p_allergen_choice jsonb default null, p_short_description boolean default false) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if coalesce(p_short_description, false) then
    perform set_config('koefteman.agent_short_description', p_proposal_id::text, true);
    perform public.agent_proposal_take_short_description(p_tenant_id, p_proposal_id);
  end if;
  return public.agent_accept_proposal_allergens(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice, p_allergen_choice);
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; p_allergen_choice: {"include": [letters]} the uncertain allergens of a list line that count; p_short_description: take the description without the part that seems to carry allergen information (payload.allergenHint.short).';
