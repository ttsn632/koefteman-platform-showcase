-- Usta liest und schreibt E-Mails (docs/USTA_MAIL.md): the business's own mailbox (info@, bestellung@, the catch-all of
-- its domain) handed to Usta by a Cloudflare Email Worker, and mails Usta drafts in the chat that leave only on the
-- person's "Senden".
--
-- 1. The Usta area 'mail' (E-Mails): owners and admins propose (read, answer, draft); default off for every business,
--    switched only by the operator on the owner's word (set_usta_area_v1, docs/USTA_BEREICHE.md).
-- 2. usta_mail_addresses: which business address belongs to which business (exact address or the catch-all "@domain"),
--    and tenant_mail_settings: the sender of the business (from address and name) and the address that gets a copy of
--    every sent mail (the sent log in the owner's own mailbox). Platform-managed like the Belege inbound domain: the
--    addresses must match the Cloudflare routing and the mail service's verified domain (set_usta_mail_settings_v1, SQL).
-- 3. usta_mail_messages: one row per received mail (metadata, category, a short summary; the full text only for 30
--    days, to draft a reply). Owners and admins read them (RLS); only the service role writes them.
-- 4. usta_mail_drafts: drafts and the send log in one table. Drafts are written through RPCs under the person's own
--    login; a draft leaves only through claim_usta_mail_send_v1, which refuses the source 'ai': only a person's click
--    ("Senden") sends. The Worker then records the outcome (finish_usta_mail_send_v1, service role).
-- 5. usta_owner_events gets the kind 'mail_new' (the owner app's feed and push, docs/USTA_APP.md).
-- 6. ai_usage_events / record_ai_usage_v1 accept the feature 'agent.mail' (Usta reading and drafting mails).
-- 7. purge_usta_mail_v1: texts after 30 days, received mails after 180 days, discarded drafts after 30 days, the send
--    log after 365 days.
-- 8. Vorführ-Modus (docs/VORFUEHRMODUS.md, customer_data_masked): the overview and every draft card come masked (addresses,
--    names, subjects, texts, file names), the text of a mail is refused, and nothing is drafted, changed, discarded or
--    sent (usta_mail_demo_guard, hint demo_mode).
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- The area (default off)
-- ---------------------------------------------------------------------------------------------
-- After every earlier area (Arbeitszeiten 9 and HACCP 10 since 202612030101).
insert into public.usta_areas(area, label, sort_order) values ('mail', 'E-Mails', 11);
insert into public.usta_role_matrix(area, role, access) values ('mail', 'owner', 'propose'), ('mail', 'admin', 'propose');
-- Every existing business gets the row, switched off (new businesses get it from the tenants trigger).
select public.ensure_tenant_usta_areas(t.id) from public.tenants t;

-- ---------------------------------------------------------------------------------------------
-- Addresses and settings (platform-managed)
-- ---------------------------------------------------------------------------------------------
create table public.usta_mail_addresses (
  -- 'info@koefteman.de' or the catch-all '@koefteman.de' (every other address of the domain). Lower case.
  address text primary key check (address = lower(address) and length(address) <= 254
    and address ~ '^([a-z0-9!#$%&''*+/=?^_`{|}~.-]{1,64})?@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index usta_mail_addresses_tenant_idx on public.usta_mail_addresses (tenant_id);
alter table public.usta_mail_addresses enable row level security;
revoke all on table public.usta_mail_addresses from public, anon, authenticated, service_role;
grant select on table public.usta_mail_addresses to authenticated;
grant select, insert, update, delete on table public.usta_mail_addresses to service_role;
create policy usta_mail_addresses_manager_select on public.usta_mail_addresses for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.usta_mail_addresses is
  'Usta E-Mails: the business addresses (or @domain catch-all) whose mail Usta reads (docs/USTA_MAIL.md). Platform-managed.';

create table public.tenant_mail_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- The sender of every mail Usta drafts: an address of the business (on the mail service's verified domain).
  from_address text not null check (from_address = lower(from_address) and length(from_address) <= 254
    and from_address ~ '^[a-z0-9!#$%&''*+/=?^_`{|}~.-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  from_name text check (from_name is null or (length(from_name) between 1 and 80 and from_name !~ '[[:cntrl:]"<>]')),
  -- A copy of every sent mail (BCC), so the owner's own mailbox keeps the sent log; null: none.
  sent_copy_to text check (sent_copy_to is null or (sent_copy_to = lower(sent_copy_to) and length(sent_copy_to) <= 254
    and sent_copy_to ~ '^[a-z0-9!#$%&''*+/=?^_`{|}~.-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$')),
  updated_at timestamptz not null default now(),
  updated_by text not null default 'system' check (length(updated_by) between 1 and 120)
);
alter table public.tenant_mail_settings enable row level security;
revoke all on table public.tenant_mail_settings from public, anon, authenticated, service_role;
grant select on table public.tenant_mail_settings to authenticated;
grant select, insert, update, delete on table public.tenant_mail_settings to service_role;
create policy tenant_mail_settings_manager_select on public.tenant_mail_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.tenant_mail_settings is
  'Usta E-Mails: sender and sent-log copy of a business (docs/USTA_MAIL.md). Written by set_usta_mail_settings_v1 only.';

-- The operator's switch board for one business (SQL, on the owner's word; audited in platform_audit_events):
--   select public.set_usta_mail_settings_v1('<tenant>', '{info@koefteman.de,bestellung@koefteman.example,@koefteman.de}',
--     'info@koefteman.de', 'Köfteman', '<postfach des inhabers>', '<wer>, <Datum>');
-- p_addresses replaces the business's addresses; an address of another business is refused (address_taken).
create function public.set_usta_mail_settings_v1(p_tenant_id uuid, p_addresses text[], p_from_address text, p_from_name text,
  p_sent_copy_to text, p_actor text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_new jsonb; v_addresses text[];
begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  v_addresses := (select coalesce(array_agg(distinct lower(btrim(a)) order by lower(btrim(a))), '{}')
                    from unnest(coalesce(p_addresses, '{}')) a where btrim(coalesce(a, '')) <> '');
  if exists (select 1 from public.usta_mail_addresses where address = any (v_addresses) and tenant_id <> p_tenant_id) then
    raise exception 'An address belongs to another business' using errcode = '23505', hint = 'address_taken';
  end if;
  select jsonb_build_object('addresses', (select coalesce(jsonb_agg(address order by address), '[]'::jsonb) from public.usta_mail_addresses where tenant_id = p_tenant_id),
      'fromAddress', s.from_address, 'fromName', s.from_name, 'sentCopyTo', s.sent_copy_to)
    into v_old from (select 1) x left join public.tenant_mail_settings s on s.tenant_id = p_tenant_id;
  delete from public.usta_mail_addresses where tenant_id = p_tenant_id and not (address = any (v_addresses));
  insert into public.usta_mail_addresses(address, tenant_id) select a, p_tenant_id from unnest(v_addresses) a
    on conflict (address) do nothing;
  insert into public.tenant_mail_settings(tenant_id, from_address, from_name, sent_copy_to, updated_at, updated_by)
  values (p_tenant_id, lower(btrim(p_from_address)), nullif(btrim(coalesce(p_from_name, '')), ''), nullif(lower(btrim(coalesce(p_sent_copy_to, ''))), ''), now(), trim(p_actor))
  on conflict (tenant_id) do update set from_address = excluded.from_address, from_name = excluded.from_name,
    sent_copy_to = excluded.sent_copy_to, updated_at = now(), updated_by = excluded.updated_by;
  v_new := jsonb_build_object('addresses', to_jsonb(v_addresses), 'fromAddress', lower(btrim(p_from_address)),
    'fromName', nullif(btrim(coalesce(p_from_name, '')), ''), 'sentCopyTo', nullif(lower(btrim(coalesce(p_sent_copy_to, ''))), ''));
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'usta.mail_settings_set', v_old || jsonb_build_object('tenantId', p_tenant_id), v_new || jsonb_build_object('tenantId', p_tenant_id));
  return v_new || jsonb_build_object('tenantId', p_tenant_id);
exception when check_violation then
  raise exception 'invalid mail settings' using errcode = '22023', hint = 'invalid_settings';
end $$;
revoke all on function public.set_usta_mail_settings_v1(uuid, text[], text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Received mails
-- ---------------------------------------------------------------------------------------------
create table public.usta_mail_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- The Message-ID header (a redelivery of the same mail adds nothing).
  message_id text not null check (length(message_id) between 1 and 300),
  -- The business address it was sent to, the sender (From, Reply-To) and the Date header.
  to_address text check (to_address is null or length(to_address) <= 254),
  from_address text check (from_address is null or length(from_address) <= 254),
  from_name text check (from_name is null or length(from_name) <= 200),
  reply_to text check (reply_to is null or length(reply_to) <= 254),
  subject text check (subject is null or length(subject) <= 300),
  sent_at timestamptz,
  received_at timestamptz not null default now(),
  -- For a reply in the same thread: the mail's References header (the Message-ID is the In-Reply-To).
  references_header text check (references_header is null or length(references_header) <= 2000),
  -- What it is (apps/admin/src/ustaMailModel.ts MAIL_CATEGORIES). newsletter and spam are stored silently (no event, no push).
  category text not null check (category in ('inquiry','reservation','order','supplier','invoice','complaint','application',
    'authority','other','newsletter','spam')),
  -- How Usta read it: model (summary by the model), no_model (Usta's model off or the budget used up), credentials (holds
  -- access data or a secret link: never sent to a model), sensitive (a sensitive letter: never sent to a model), bulk
  -- (newsletter, advertising: not read), invoice (its attachments went to Belege), failed (the model failed).
  analysis text not null check (analysis in ('model','no_model','credentials','sensitive','bulk','invoice','failed','spam')),
  summary text check (summary is null or length(summary) <= 600),
  -- The full text, only to draft a reply; purged after 30 days (purge_usta_mail_v1).
  body_text text check (body_text is null or length(body_text) <= 20000),
  body_purged_at timestamptz,
  silent boolean not null default false,
  attachment_names text[] not null default '{}' check (cardinality(attachment_names) <= 10),
  -- The Belege created from its attachments (docs/BELEGE.md).
  document_ids uuid[] not null default '{}' check (cardinality(document_ids) <= 10),
  status text not null default 'open' check (status in ('open','done')),
  done_at timestamptz,
  done_by uuid references auth.users(id) on delete set null,
  unique (tenant_id, message_id)
);
create index usta_mail_messages_tenant_idx on public.usta_mail_messages (tenant_id, received_at desc);
alter table public.usta_mail_messages enable row level security;
revoke all on table public.usta_mail_messages from public, anon, authenticated, service_role;
grant select on table public.usta_mail_messages to authenticated;
grant select, insert, update, delete on table public.usta_mail_messages to service_role;
create policy usta_mail_messages_manager_select on public.usta_mail_messages for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.usta_mail_messages is
  'Usta E-Mails: received mails of the business (metadata, category, summary; text for 30 days). docs/USTA_MAIL.md.';

-- ---------------------------------------------------------------------------------------------
-- Drafts and the send log
-- ---------------------------------------------------------------------------------------------
create table public.usta_mail_drafts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- The received mail this answers (null: a new mail).
  mail_id uuid references public.usta_mail_messages(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','sending','sent','failed','discarded')),
  from_address text not null check (length(from_address) between 3 and 254),
  from_name text check (from_name is null or length(from_name) <= 80),
  to_addresses text[] not null check (cardinality(to_addresses) between 1 and 10),
  cc_addresses text[] not null default '{}' check (cardinality(cc_addresses) <= 10),
  -- The sent-log copy (BCC) as it was when the draft was sent.
  bcc_address text check (bcc_address is null or length(bcc_address) <= 254),
  subject text not null check (length(subject) between 1 and 300),
  -- The text; purged 30 days after it was sent or discarded (purge_usta_mail_v1), the log keeps the rest.
  body_text text check (body_text is null or length(body_text) <= 20000),
  body_purged_at timestamptz,
  -- Belege attached: [{documentId, fileName, mimeType, sizeBytes}] (at most 5, together at most 10 MB).
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 5),
  in_reply_to text check (in_reply_to is null or length(in_reply_to) <= 300),
  references_header text check (references_header is null or length(references_header) <= 2000),
  source text not null check (source in ('ai','admin_ui','api')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  attempt integer not null default 0 check (attempt between 0 and 20),
  sending_at timestamptz,
  sent_by uuid references auth.users(id) on delete set null,
  sent_at timestamptz,
  -- The mail service's id of the sent mail and the code of the last failure (never its message).
  provider_id text check (provider_id is null or provider_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
  error_code text check (error_code is null or error_code ~ '^[a-z0-9_]{1,60}$'),
  discarded_at timestamptz,
  constraint usta_mail_drafts_body check (status not in ('draft','sending') or body_text is not null)
);
create index usta_mail_drafts_tenant_idx on public.usta_mail_drafts (tenant_id, status, updated_at desc);
create index usta_mail_drafts_mail_idx on public.usta_mail_drafts (mail_id) where mail_id is not null;
alter table public.usta_mail_drafts enable row level security;
revoke all on table public.usta_mail_drafts from public, anon, authenticated, service_role;
grant select on table public.usta_mail_drafts to authenticated;
grant select, insert, update, delete on table public.usta_mail_drafts to service_role;
create policy usta_mail_drafts_manager_select on public.usta_mail_drafts for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.usta_mail_drafts is
  'Usta E-Mails: drafts and the send log (docs/USTA_MAIL.md). Nothing is sent without the person''s "Senden" (claim_usta_mail_send_v1).';

-- ---------------------------------------------------------------------------------------------
-- The owner app's feed: the kind 'mail_new'
-- ---------------------------------------------------------------------------------------------
alter table public.usta_owner_events drop constraint usta_owner_events_kind_check;
alter table public.usta_owner_events add constraint usta_owner_events_kind_check
  check (kind in ('order_unaccepted','order_unpaid','payment_pending','payment_review','payment_alert',
    'sumup_problem','kiosk_payment','document_new','register_problem','haccp_missing','haccp_over_limit','day_summary','mail_new'));

-- ---------------------------------------------------------------------------------------------
-- AI usage: the feature 'agent.mail' (as 202612030201, every earlier feature kept, with the new feature)
-- ---------------------------------------------------------------------------------------------
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
    'agent.hours','agent.stats','agent.staff','agent.haccp','agent.promotions','agent.loyalty','agent.delivery','agent.mail'));

create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
      'agent.hours','agent.stats','agent.staff','agent.haccp','agent.promotions','agent.loyalty','agent.delivery','agent.mail') then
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

-- ---------------------------------------------------------------------------------------------
-- Inbound (service role): the Worker's email() handler
-- ---------------------------------------------------------------------------------------------
-- The business of an address: the exact address, else the catch-all of its domain. enabled: Usta and its area E-Mails
-- on, the business active. Also what the Belege route needs: whether the business's Belege address takes mail and its
-- allowed senders (docs/BELEGE.md), and the business's own addresses (to never read its own mail back).
create function public.usta_mail_route_v1(p_address text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with a as (
    select m.tenant_id from public.usta_mail_addresses m
     where m.address = lower(btrim(p_address))
        or (m.address = '@' || split_part(lower(btrim(p_address)), '@', 2)
            and not exists (select 1 from public.usta_mail_addresses x where x.address = lower(btrim(p_address))))
     order by (m.address = lower(btrim(p_address))) desc limit 1)
  select jsonb_build_object('tenantId', a.tenant_id,
    'enabled', coalesce((public.usta_area_access(a.tenant_id, 'mail', null)->>'enabled')::boolean, false),
    'businessName', t.name,
    'fromAddress', s.from_address,
    'ownAddresses', (select coalesce(jsonb_agg(m.address), '[]'::jsonb) from public.usta_mail_addresses m where m.tenant_id = a.tenant_id),
    'documents', coalesce(d.inbound_enabled, false),
    'documentSenders', coalesce(to_jsonb(d.inbound_senders), '[]'::jsonb))
  from a join public.tenants t on t.id = a.tenant_id
  left join public.tenant_mail_settings s on s.tenant_id = a.tenant_id
  left join public.accounting_document_settings d on d.tenant_id = a.tenant_id $$;
revoke all on function public.usta_mail_route_v1(text) from public, anon, authenticated;
grant execute on function public.usta_mail_route_v1(text) to service_role;

-- One received mail: the row, an event for the owner app (unless silent) and Usta's reply draft (if any). A redelivery
-- of the same Message-ID adds nothing and returns the stored id (duplicate: true). An event or draft that does not fit
-- (skipped: ['event'|'reply']) never costs the mail its row. The event carries the category and
-- the short summary only (no address); the draft is addressed to the sender.
create function public.record_usta_mail_v1(p_tenant_id uuid, p_mail jsonb, p_event jsonb default null, p_reply jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_settings public.tenant_mail_settings; v_to text; v_extras text[] := '{}';
begin
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then
    raise exception 'Unknown or inactive restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_mail is null or jsonb_typeof(p_mail) <> 'object' or coalesce(p_mail->>'messageId', '') = '' then
    raise exception 'A mail needs a message id' using errcode = '22023', hint = 'invalid_input';
  end if;
  select id into v_id from public.usta_mail_messages where tenant_id = p_tenant_id and message_id = p_mail->>'messageId';
  if v_id is not null then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
  insert into public.usta_mail_messages(tenant_id, message_id, to_address, from_address, from_name, reply_to, subject, sent_at,
    references_header, category, analysis, summary, body_text, silent, attachment_names, document_ids)
  values (p_tenant_id, p_mail->>'messageId', p_mail->>'to', p_mail->>'from', p_mail->>'fromName', p_mail->>'replyTo', p_mail->>'subject',
    (p_mail->>'date')::timestamptz, p_mail->>'references', p_mail->>'category', p_mail->>'analysis', p_mail->>'summary', p_mail->>'text',
    coalesce((p_mail->>'silent')::boolean, false),
    coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p_mail->'attachmentNames', '[]'::jsonb)) x), '{}'),
    coalesce((select array_agg(d.id) from public.accounting_documents d
               where d.tenant_id = p_tenant_id and d.id in (select x::uuid from jsonb_array_elements_text(coalesce(p_mail->'documentIds', '[]'::jsonb)) x)), '{}'))
  returning id into v_id;
  -- The event and the reply draft are extras: if one of them does not fit, the mail itself stays recorded.
  if p_event is not null and not coalesce((p_mail->>'silent')::boolean, false) then
    begin
      insert into public.usta_owner_events(tenant_id, kind, event_key, severity, title, reason, admin_view, item_count, occurred_at)
      values (p_tenant_id, 'mail_new', 'mail_new:' || v_id::text, coalesce(p_event->>'severity', 'info'), left(p_event->>'title', 120),
        left(p_event->>'reason', 300), 'mail', 1, now())
      on conflict (tenant_id, event_key) do nothing;
    exception when check_violation or not_null_violation then
      v_extras := array_append(v_extras, 'event');
    end;
  end if;
  if p_reply is not null then
    select * into v_settings from public.tenant_mail_settings where tenant_id = p_tenant_id;
    v_to := lower(btrim(coalesce(nullif(p_mail->>'replyTo', ''), p_mail->>'from')));
    if v_settings.tenant_id is not null and public.usta_mail_address_ok(v_to) then
      begin
        insert into public.usta_mail_drafts(tenant_id, mail_id, from_address, from_name, to_addresses, subject, body_text, in_reply_to,
          references_header, source)
        values (p_tenant_id, v_id, v_settings.from_address, v_settings.from_name, array[v_to], left(p_reply->>'subject', 300), p_reply->>'body',
          left(p_mail->>'messageId', 300), left(btrim(concat_ws(' ', p_mail->>'references', p_mail->>'messageId')), 2000), 'ai');
      exception when check_violation or not_null_violation then
        v_extras := array_append(v_extras, 'reply');
      end;
    else
      v_extras := array_append(v_extras, 'reply');
    end if;
  end if;
  return jsonb_build_object('id', v_id, 'duplicate', false, 'skipped', to_jsonb(v_extras));
exception when check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise exception 'invalid mail' using errcode = '22023', hint = 'invalid_input';
end $$;
revoke all on function public.record_usta_mail_v1(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_usta_mail_v1(uuid, jsonb, jsonb, jsonb) to service_role;

-- Retention (hourly in the cron): texts 30 days after receipt (received) or after sending/discarding (drafts); received
-- mails after 180 days; discarded drafts after 30 days; the send log after 365 days. An open draft keeps its text.
create function public.purge_usta_mail_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_texts integer; v_draft_texts integer; v_mails integer; v_drafts integer;
begin
  update public.usta_mail_messages set body_text = null, body_purged_at = now()
   where body_text is not null and received_at < now() - interval '30 days';
  get diagnostics v_texts = row_count;
  update public.usta_mail_drafts set body_text = null, body_purged_at = now()
   where body_text is not null and status in ('sent','failed','discarded')
     and coalesce(sent_at, discarded_at, updated_at) < now() - interval '30 days';
  get diagnostics v_draft_texts = row_count;
  delete from public.usta_mail_drafts where (status = 'discarded' and coalesce(discarded_at, updated_at) < now() - interval '30 days')
     or (status in ('sent','failed') and coalesce(sent_at, updated_at) < now() - interval '365 days')
     or (status = 'draft' and updated_at < now() - interval '180 days');
  get diagnostics v_drafts = row_count;
  delete from public.usta_mail_messages where received_at < now() - interval '180 days';
  get diagnostics v_mails = row_count;
  return jsonb_build_object('texts', v_texts + v_draft_texts, 'mails', v_mails, 'drafts', v_drafts);
end $$;
revoke all on function public.purge_usta_mail_v1() from public, anon, authenticated;
grant execute on function public.purge_usta_mail_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- The person (owners and admins of an active business with Usta and its area E-Mails on)
-- ---------------------------------------------------------------------------------------------
-- An address as the drafts keep it: trimmed, lower case, one plain address (no name, no list).
create function public.usta_mail_address_ok(p_address text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_address is not null and length(p_address) <= 254
    and p_address ~ '^[a-z0-9!#$%&''*+/=?^_`{|}~.-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' $$;
revoke all on function public.usta_mail_address_ok(text) from public, anon;
grant execute on function public.usta_mail_address_ok(text) to authenticated, service_role;

-- In the Vorführ-Modus nothing of a mail is read in full, drafted, changed, discarded or sent: masked values are never
-- saved and nothing leaves. Internal.
create function public.usta_mail_demo_guard(p_tenant_id uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.customer_data_masked(p_tenant_id) then
    raise exception 'Usta drafts and sends no mail in the Vorführ-Modus' using errcode = '42501', hint = 'demo_mode';
  end if;
end $$;
revoke all on function public.usta_mail_demo_guard(uuid) from public, anon, authenticated;

-- Everything the Mail page and the app need in one read: whether the area is on for the person, the settings, the
-- received mails (newest first, 100), the open drafts and the send log (100). Texts of received mails are not in the
-- list (only the summary); a draft brings its own text.
create function public.usta_mail_overview_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_access jsonb; v_masked boolean;
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may do this' using errcode = '42501';
  end if;
  v_access := public.usta_area_access(p_tenant_id, 'mail', auth.uid());
  v_masked := public.customer_data_masked(p_tenant_id);
  return jsonb_build_object(
    'enabled', coalesce((v_access->>'enabled')::boolean, false) and v_access->>'access' = 'propose',
    'masked', v_masked,
    'settings', (select jsonb_build_object('fromAddress', s.from_address, 'fromName', s.from_name, 'sentCopyTo', s.sent_copy_to,
        'addresses', (select coalesce(jsonb_agg(a.address order by a.address), '[]'::jsonb) from public.usta_mail_addresses a where a.tenant_id = p_tenant_id))
      from public.tenant_mail_settings s where s.tenant_id = p_tenant_id),
    'mails', (select coalesce(jsonb_agg(case when v_masked then jsonb_build_object('id', m.id, 'from', public.demo_mask_email(m.from_address),
        'fromName', public.demo_mask_name(m.from_name), 'replyTo', public.demo_mask_email(m.reply_to), 'to', public.demo_mask_email(m.to_address),
        'subject', 'Betreff ausgeblendet', 'receivedAt', m.received_at, 'category', m.category, 'analysis', m.analysis,
        'summary', case when m.summary is not null then 'Zusammenfassung ausgeblendet' end, 'silent', m.silent, 'attachmentNames', '[]'::jsonb,
        'documentIds', to_jsonb(m.document_ids), 'status', m.status, 'hasText', m.body_text is not null, 'masked', true)
      else jsonb_build_object('id', m.id, 'from', m.from_address, 'fromName', m.from_name, 'replyTo', m.reply_to,
        'to', m.to_address, 'subject', m.subject, 'receivedAt', m.received_at, 'category', m.category, 'analysis', m.analysis,
        'summary', m.summary, 'silent', m.silent, 'attachmentNames', to_jsonb(m.attachment_names), 'documentIds', to_jsonb(m.document_ids),
        'status', m.status, 'hasText', m.body_text is not null) end order by m.received_at desc), '[]'::jsonb)
      from (select * from public.usta_mail_messages where tenant_id = p_tenant_id order by received_at desc limit 100) m),
    'drafts', (select coalesce(jsonb_agg(public.usta_mail_draft_json(d) order by d.updated_at desc), '[]'::jsonb)
      from public.usta_mail_drafts d where d.id in (select x.id from public.usta_mail_drafts x
        where x.tenant_id = p_tenant_id and x.status in ('draft','sending','failed') order by x.updated_at desc limit 50)),
    'log', (select coalesce(jsonb_agg(public.usta_mail_draft_json(d) - 'body' order by coalesce(d.sent_at, d.updated_at) desc), '[]'::jsonb)
      from public.usta_mail_drafts d where d.id in (select x.id from public.usta_mail_drafts x
        where x.tenant_id = p_tenant_id and x.status in ('sent','failed') order by coalesce(x.sent_at, x.updated_at) desc limit 100)));
end $$;

-- A draft as the person sees it (the card). In the Vorführ-Modus: recipients, subject, text and file names masked.
create function public.usta_mail_draft_json(d public.usta_mail_drafts) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', d.id, 'mailId', d.mail_id, 'status', d.status, 'from', d.from_address, 'fromName', d.from_name,
    'to', case when x.masked then (select coalesce(jsonb_agg(public.demo_mask_email(a)), '[]'::jsonb) from unnest(d.to_addresses) a) else to_jsonb(d.to_addresses) end,
    'cc', case when x.masked then (select coalesce(jsonb_agg(public.demo_mask_email(a)), '[]'::jsonb) from unnest(d.cc_addresses) a) else to_jsonb(d.cc_addresses) end,
    'bcc', d.bcc_address, 'subject', case when x.masked then 'Betreff ausgeblendet' else d.subject end,
    'body', case when x.masked then null else d.body_text end,
    'attachments', case when x.masked then (select coalesce(jsonb_agg(a || jsonb_build_object('fileName', 'Anhang ausgeblendet')), '[]'::jsonb)
        from jsonb_array_elements(d.attachments) a) else d.attachments end,
    'inReplyTo', d.in_reply_to is not null, 'source', d.source, 'createdAt', d.created_at,
    'updatedAt', d.updated_at, 'sentAt', d.sent_at, 'errorCode', d.error_code, 'masked', x.masked,
    'sentCopyTo', (select s.sent_copy_to from public.tenant_mail_settings s where s.tenant_id = d.tenant_id))
  from (select public.customer_data_masked(d.tenant_id) as masked) x $$;
revoke all on function public.usta_mail_draft_json(public.usta_mail_drafts) from public, anon, authenticated;
revoke all on function public.usta_mail_overview_v1(uuid) from public, anon;
grant execute on function public.usta_mail_overview_v1(uuid) to authenticated;

-- The text of one received mail, for the person (the "Text anzeigen" of the Mail page) and for Usta's reply draft
-- (the Worker reads it under the person's login). Null after the 30 days.
create function public.usta_mail_text_v1(p_tenant_id uuid, p_mail_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m public.usta_mail_messages;
begin
  perform public.usta_area_role(p_tenant_id, 'mail', 'propose');
  perform public.usta_mail_demo_guard(p_tenant_id);
  select * into m from public.usta_mail_messages where id = p_mail_id and tenant_id = p_tenant_id;
  if m.id is null then raise exception 'mail not found' using errcode = 'P0002', hint = 'not_found'; end if;
  return jsonb_build_object('id', m.id, 'from', m.from_address, 'fromName', m.from_name, 'replyTo', m.reply_to, 'subject', m.subject,
    'receivedAt', m.received_at, 'category', m.category, 'analysis', m.analysis, 'summary', m.summary, 'text', m.body_text,
    'attachmentNames', to_jsonb(m.attachment_names));
end $$;
revoke all on function public.usta_mail_text_v1(uuid, uuid) from public, anon;
grant execute on function public.usta_mail_text_v1(uuid, uuid) to authenticated;

-- A new draft (p_draft_id null) or a changed one ("Bearbeiten"; only a draft or a failed one, not while it is sent, and
-- not one whose send the mail service did not confirm: send_unconfirmed, it may have left; a change would send it anew).
-- Recipients are checked (plain addresses, 1–10 To, up to 10 CC); attachments are Belege of this business (at most 5,
-- together at most 10 MB). A reply (p_mail_id) answers in the mail's thread (In-Reply-To, References). The sender is
-- always the business's from address. p_source 'ai' marks a draft Usta wrote; it is saved like any other and still
-- sent only by a person. Audited when created. Returns the draft.
create function public.save_usta_mail_draft_v1(p_tenant_id uuid, p_draft_id uuid, p_mail_id uuid, p_to text[], p_cc text[],
  p_subject text, p_body text, p_attachments uuid[], p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_settings public.tenant_mail_settings; v_mail public.usta_mail_messages; v_draft public.usta_mail_drafts;
  v_to text[]; v_cc text[]; v_attachments jsonb; v_size bigint; v_subject text := btrim(coalesce(p_subject, '')); v_body text := coalesce(p_body, '');
begin
  if p_source is null or p_source not in ('ai','admin_ui','api') then
    raise exception 'Invalid source' using errcode = '22023', hint = 'invalid_source';
  end if;
  v_role := public.usta_area_role(p_tenant_id, 'mail', 'propose');
  perform public.usta_mail_demo_guard(p_tenant_id);
  select * into v_settings from public.tenant_mail_settings where tenant_id = p_tenant_id;
  if v_settings.tenant_id is null then
    raise exception 'No sender set up for this business' using errcode = '55000', hint = 'mail_not_configured';
  end if;
  v_to := (select coalesce(array_agg(distinct lower(btrim(a))), '{}') from unnest(coalesce(p_to, '{}')) a where btrim(coalesce(a, '')) <> '');
  v_cc := (select coalesce(array_agg(distinct lower(btrim(a))), '{}') from unnest(coalesce(p_cc, '{}')) a where btrim(coalesce(a, '')) <> ''
             and not (lower(btrim(a)) = any (v_to)));
  if cardinality(v_to) not between 1 and 10 or cardinality(v_cc) > 10
     or exists (select 1 from unnest(v_to || v_cc) a where not public.usta_mail_address_ok(a)) then
    raise exception 'Invalid recipients' using errcode = '22023', hint = 'invalid_recipients';
  end if;
  if length(v_subject) not between 1 and 300 or v_subject ~ '[[:cntrl:]]' then
    raise exception 'Invalid subject' using errcode = '22023', hint = 'invalid_subject';
  end if;
  if length(btrim(v_body)) = 0 or length(v_body) > 20000 then
    raise exception 'Invalid text' using errcode = '22023', hint = 'invalid_body';
  end if;
  if cardinality(coalesce(p_attachments, '{}')) > 5 then
    raise exception 'Too many attachments' using errcode = '22023', hint = 'too_many_attachments';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('documentId', d.id, 'fileName', d.file_name, 'mimeType', d.mime_type, 'sizeBytes', d.size_bytes)
           order by array_position(p_attachments, d.id)), '[]'::jsonb), coalesce(sum(d.size_bytes), 0)
    into v_attachments, v_size
    from public.accounting_documents d where d.tenant_id = p_tenant_id and d.id = any (coalesce(p_attachments, '{}'));
  if jsonb_array_length(v_attachments) <> cardinality(array(select distinct x from unnest(coalesce(p_attachments, '{}')) x)) then
    raise exception 'Unknown attachment' using errcode = '22023', hint = 'invalid_attachment';
  end if;
  if v_size > 10485760 then
    raise exception 'Attachments too large' using errcode = '22023', hint = 'attachments_too_large';
  end if;
  if p_draft_id is null then
    if p_mail_id is not null then
      select * into v_mail from public.usta_mail_messages where id = p_mail_id and tenant_id = p_tenant_id;
      if v_mail.id is null then raise exception 'mail not found' using errcode = 'P0002', hint = 'not_found'; end if;
    end if;
    insert into public.usta_mail_drafts(tenant_id, mail_id, from_address, from_name, to_addresses, cc_addresses, subject, body_text,
      attachments, in_reply_to, references_header, source, created_by, updated_by)
    values (p_tenant_id, v_mail.id, v_settings.from_address, v_settings.from_name, v_to, v_cc, v_subject, v_body, v_attachments,
      v_mail.message_id, case when v_mail.id is not null then left(btrim(concat_ws(' ', v_mail.references_header, v_mail.message_id)), 2000) end,
      p_source, auth.uid(), auth.uid())
    returning * into v_draft;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'usta_mail.draft', v_draft.id::text, null,
      jsonb_build_object('reply', v_mail.id is not null, 'recipients', (cardinality(v_to) + cardinality(v_cc))::text));
  else
    update public.usta_mail_drafts set to_addresses = v_to, cc_addresses = v_cc, subject = v_subject, body_text = v_body,
      attachments = v_attachments, updated_at = now(), updated_by = auth.uid(),
      status = 'draft', error_code = null
     where id = p_draft_id and tenant_id = p_tenant_id and status in ('draft','failed') and error_code is distinct from 'send_unconfirmed'
    returning * into v_draft;
    if v_draft.id is null then
      if exists (select 1 from public.usta_mail_drafts where id = p_draft_id and tenant_id = p_tenant_id and status = 'failed' and error_code = 'send_unconfirmed') then
        raise exception 'This mail may already have been sent' using errcode = '55000', hint = 'send_unconfirmed';
      end if;
      if exists (select 1 from public.usta_mail_drafts where id = p_draft_id and tenant_id = p_tenant_id) then
        raise exception 'This mail can no longer be changed' using errcode = '55000', hint = 'invalid_status';
      end if;
      raise exception 'draft not found' using errcode = 'P0002', hint = 'not_found';
    end if;
  end if;
  return public.usta_mail_draft_json(v_draft);
end $$;
revoke all on function public.save_usta_mail_draft_v1(uuid, uuid, uuid, text[], text[], text, text, uuid[], text) from public, anon;
grant execute on function public.save_usta_mail_draft_v1(uuid, uuid, uuid, text[], text[], text, text, uuid[], text) to authenticated;

-- "Verwerfen": a draft (or a failed one) is put aside; audited.
create function public.discard_usta_mail_draft_v1(p_tenant_id uuid, p_draft_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_draft public.usta_mail_drafts;
begin
  v_role := public.usta_area_role(p_tenant_id, 'mail', 'propose');
  perform public.usta_mail_demo_guard(p_tenant_id);
  update public.usta_mail_drafts set status = 'discarded', discarded_at = now(), updated_at = now(), updated_by = auth.uid()
   where id = p_draft_id and tenant_id = p_tenant_id and status in ('draft','failed')
  returning * into v_draft;
  if v_draft.id is null then
    if exists (select 1 from public.usta_mail_drafts where id = p_draft_id and tenant_id = p_tenant_id) then
      raise exception 'This mail can no longer be discarded' using errcode = '55000', hint = 'invalid_status';
    end if;
    raise exception 'draft not found' using errcode = 'P0002', hint = 'not_found';
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, coalesce(p_source, 'admin_ui'), 'usta_mail.discard', v_draft.id::text, null, null);
  return public.usta_mail_draft_json(v_draft);
end $$;
revoke all on function public.discard_usta_mail_draft_v1(uuid, uuid, text) from public, anon;
grant execute on function public.discard_usta_mail_draft_v1(uuid, uuid, text) to authenticated;

-- "Senden": the person's own click. A draft (or a failed one: a new attempt) becomes 'sending' for this person, the
-- sent-log copy is fixed, audited, and the Worker gets what it needs to send (also each attachment's file in Storage).
-- A mail stuck in 'sending' for 10 minutes (the Worker stopped), or one whose send the mail service did not confirm
-- (send_unconfirmed: a timeout or a 5xx, it may have left), is claimed again with the same attempt: the same
-- idempotency key at the mail service, so it is not sent twice. The source 'ai' is refused: Usta never sends.
create function public.claim_usta_mail_send_v1(p_tenant_id uuid, p_draft_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_draft public.usta_mail_drafts; v_copy text;
begin
  if p_source is null or p_source not in ('admin_ui','api') then
    raise exception 'Only a person sends a mail' using errcode = '42501', hint = 'confirm_required';
  end if;
  v_role := public.usta_area_role(p_tenant_id, 'mail', 'propose');
  perform public.usta_mail_demo_guard(p_tenant_id);
  select sent_copy_to into v_copy from public.tenant_mail_settings where tenant_id = p_tenant_id;
  update public.usta_mail_drafts set status = 'sending', sending_at = now(), sent_by = auth.uid(), bcc_address = v_copy,
      attempt = case when status = 'sending' or error_code = 'send_unconfirmed' then attempt else attempt + 1 end, error_code = null, updated_at = now()
   where id = p_draft_id and tenant_id = p_tenant_id
     and (status in ('draft','failed') or (status = 'sending' and sending_at < now() - interval '10 minutes'))
     and attempt < 20
  returning * into v_draft;
  if v_draft.id is null then
    select * into v_draft from public.usta_mail_drafts where id = p_draft_id and tenant_id = p_tenant_id;
    if v_draft.id is null then raise exception 'draft not found' using errcode = 'P0002', hint = 'not_found'; end if;
    if v_draft.status = 'sent' then raise exception 'Already sent' using errcode = '55000', hint = 'already_sent'; end if;
    if v_draft.status = 'sending' then raise exception 'Being sent' using errcode = '55000', hint = 'send_pending'; end if;
    raise exception 'This mail can no longer be sent' using errcode = '55000', hint = 'invalid_status';
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'usta_mail.send', v_draft.id::text, null,
    jsonb_build_object('attempt', v_draft.attempt::text, 'recipients', (cardinality(v_draft.to_addresses) + cardinality(v_draft.cc_addresses))::text));
  return public.usta_mail_draft_json(v_draft) || jsonb_build_object('attempt', v_draft.attempt,
    'inReplyTo', v_draft.in_reply_to, 'references', v_draft.references_header,
    'files', (select coalesce(jsonb_agg(jsonb_build_object('documentId', d.id, 'path', d.file_path, 'fileName', d.file_name, 'mimeType', d.mime_type)
        order by a.ord), '[]'::jsonb)
      from jsonb_array_elements(v_draft.attachments) with ordinality a(item, ord)
      join public.accounting_documents d on d.id = (a.item->>'documentId')::uuid and d.tenant_id = p_tenant_id));
end $$;
revoke all on function public.claim_usta_mail_send_v1(uuid, uuid, text) from public, anon;
grant execute on function public.claim_usta_mail_send_v1(uuid, uuid, text) to authenticated;

-- The Worker's outcome of a claimed send (service role): sent (with the mail service's id) or failed (with a code; the
-- person may correct and send again). Only a mail in 'sending' changes. A reply marks its received mail done.
create function public.finish_usta_mail_send_v1(p_tenant_id uuid, p_draft_id uuid, p_ok boolean, p_provider_id text, p_error_code text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_draft public.usta_mail_drafts;
begin
  update public.usta_mail_drafts set status = case when p_ok then 'sent' else 'failed' end,
      sent_at = case when p_ok then now() end, provider_id = case when p_ok then p_provider_id end,
      error_code = case when p_ok then null else coalesce(p_error_code, 'send_failed') end, updated_at = now()
   where id = p_draft_id and tenant_id = p_tenant_id and status = 'sending'
  returning * into v_draft;
  if v_draft.id is null then raise exception 'not sending' using errcode = '55000', hint = 'invalid_status'; end if;
  if p_ok and v_draft.mail_id is not null then
    update public.usta_mail_messages set status = 'done', done_at = now(), done_by = v_draft.sent_by
     where id = v_draft.mail_id and tenant_id = p_tenant_id and status = 'open';
    update public.usta_owner_events set status = 'done', done_at = now(), done_by = v_draft.sent_by, updated_at = now()
     where tenant_id = p_tenant_id and event_key = 'mail_new:' || v_draft.mail_id::text and status = 'open';
  end if;
  return public.usta_mail_draft_json(v_draft);
end $$;
revoke all on function public.finish_usta_mail_send_v1(uuid, uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.finish_usta_mail_send_v1(uuid, uuid, boolean, text, text) to service_role;

-- "Erledigt" / open again for a received mail (also closes or reopens its event in the app). Audited.
create function public.set_usta_mail_status_v1(p_tenant_id uuid, p_mail_id uuid, p_done boolean, p_source text default 'admin_ui')
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before text; v_after text := case when p_done then 'done' else 'open' end;
begin
  v_role := public.usta_area_role(p_tenant_id, 'mail', 'propose');
  select status into v_before from public.usta_mail_messages where id = p_mail_id and tenant_id = p_tenant_id for update;
  if v_before is null then raise exception 'mail not found' using errcode = 'P0002', hint = 'not_found'; end if;
  if v_before = v_after then return v_after; end if;
  update public.usta_mail_messages set status = v_after, done_at = case when p_done then now() end, done_by = case when p_done then auth.uid() end
   where id = p_mail_id and tenant_id = p_tenant_id;
  update public.usta_owner_events set status = v_after, done_at = case when p_done then now() end,
      done_by = case when p_done then auth.uid() end, updated_at = now()
   where tenant_id = p_tenant_id and event_key = 'mail_new:' || p_mail_id::text and status in ('open','done');
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, coalesce(p_source, 'admin_ui'), case when p_done then 'usta_mail.done' else 'usta_mail.reopen' end,
    p_mail_id::text, jsonb_build_object('status', v_before), jsonb_build_object('status', v_after));
  return v_after;
end $$;
revoke all on function public.set_usta_mail_status_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_usta_mail_status_v1(uuid, uuid, boolean, text) to authenticated;
