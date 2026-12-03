-- Personalbogen follow-up (docs/PERSONALBOGEN.md): the admin app asks on every start and every switch of restaurant or
-- role whether the signed-in account has its own Personalbogen and whether it is still to be filled in, so it can show
-- "Mein Personalbogen" in the navigation and open it as the start page. Until now that question went through
-- staff_record_for_self_v1, which returns the employee's envelopes and logs a 'viewed' event, so the Verlauf showed a
-- view on every app start even when the person never opened the form. The navigation needs only linked and the status.
--
-- * staff_record_status_for_self_v1(actor, tenant, source): {linked:false} when the calling account has no record in
--   this restaurant (e.g. the shared counter tablet), otherwise {linked:true, status} with the status as shown
--   ('exited' from the exit date on). No envelope, no other column, and no staff_record_events row: nothing of the
--   record's content is read. staff_record_for_self_v1 stays as it is and keeps logging 'viewed' for the real view
--   ("Mein Personalbogen" opened) and for the read before a save.
-- * The same caller checks as the other self RPCs (staff_record_caller): source 'ai' refused first (hint ai_refused,
--   owner decision 3), then a member of an active restaurant in any role. Service role only, like every Personalbogen
--   RPC of 202611051001_staff_records.sql; no table, column or grant of that migration changes.
create function public.staff_record_status_for_self_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api')
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_row public.staff_records; begin
  perform public.staff_record_caller(p_tenant_id, p_actor_user_id, p_source);
  select * into v_row from public.staff_records where tenant_id = p_tenant_id and user_id = p_actor_user_id;
  if v_row.id is null then return jsonb_build_object('linked', false); end if;
  return jsonb_build_object('linked', true, 'status', public.staff_record_status(v_row));
end $$;
revoke all on function public.staff_record_status_for_self_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.staff_record_status_for_self_v1(uuid, uuid, text) to service_role;
comment on function public.staff_record_status_for_self_v1(uuid, uuid, text) is
  'Personalbogen: whether the calling account has its own record here and its status, for the navigation. No envelope, not logged. Service role only, never for AI.';
