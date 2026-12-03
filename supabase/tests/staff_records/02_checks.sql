-- Personalbogen (staff_records): SQL checks. Each block raises on failure and prints PASS on success. Blocks keep
-- their effects and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;
create table sr.ids(name text primary key, id uuid not null);

-- S-00 access: both tables are closed to every Data API role (service_role included) with RLS on; the RPCs are
-- service-role only; the helpers and the trigger function are internal. The columns are exactly the planned ones:
-- no health data, and nothing sensitive in a plain column (it all sits in the three envelopes).
do $$ declare t text; r text; p text; f text; v text; begin
  foreach t in array array['public.staff_records','public.staff_record_events'] loop
    assert (select relrowsecurity from pg_class where oid = t::regclass), 'RLS off on ' || t;
    foreach r in array array['anon','authenticated','service_role'] loop
      foreach p in array array['select','insert','update','delete','truncate','references','trigger'] loop
        assert not has_table_privilege(r, t, p), r || ' may ' || p || ' ' || t;
      end loop;
      assert not has_any_column_privilege(r, t, 'select'), r || ' has a column grant on ' || t;
    end loop;
  end loop;
  foreach f in array array[
    'public.create_staff_record_v1(uuid,uuid,text,text,uuid,uuid,date,numeric,text)',
    'public.list_staff_records_v1(uuid,uuid,text)',
    'public.staff_record_for_manager_v1(uuid,uuid,uuid,text[],text)',
    'public.save_staff_record_employment_v1(uuid,uuid,uuid,text,text,date,numeric,date,boolean,text,text[],text[],text)',
    'public.set_staff_record_status_v1(uuid,uuid,uuid,text,text)',
    'public.staff_record_exit_v1(uuid,uuid,uuid,date,text)',
    'public.delete_staff_record_sensitive_v1(uuid,uuid,uuid,text)',
    'public.delete_staff_record_v1(uuid,uuid,uuid,text)',
    'public.export_staff_records_v1(uuid,uuid,uuid[],text[],text)',
    'public.staff_record_events_v1(uuid,uuid,uuid,text)',
    'public.staff_record_for_self_v1(uuid,uuid,text[],text)',
    'public.save_staff_record_self_v1(uuid,uuid,text,text,text,text,date,text[],text[],boolean,text)',
    'public.staff_record_status_for_self_v1(uuid,uuid,text)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may execute ' || f;
    assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated may execute ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'service_role may not execute ' || f;
  end loop;
  foreach f in array array['public.staff_record_caller(uuid,uuid,text)','public.staff_record_manager(uuid,uuid,text,boolean)',
    'public.staff_record_lock(uuid,uuid)','public.staff_record_name(text)','public.staff_record_check_input(text[],text[])',
    'public.staff_record_log(uuid,uuid,uuid,public.user_role,text,text[])','public.staff_record_json(public.staff_records)',
    'public.staff_record_status(public.staff_records)',
    'public.staff_record_envelope_ok(text)','public.staff_record_field_names_ok(text[])','public.staff_record_link_invitation()'] loop
    foreach r in array array['anon','authenticated','service_role'] loop
      assert not has_function_privilege(r, f, 'execute'), r || ' may execute helper ' || f;
    end loop;
  end loop;
  -- The functions with "staff_record" in their name are exactly the ones above (nothing granted by accident).
  assert (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname ~ 'staff_record') = 24,
    'unexpected staff functions: ' || (select string_agg(proname, ',') from pg_proc where pronamespace = 'public'::regnamespace and proname ~ 'staff_record');
  assert (select array_agg(attname::text order by attnum) from pg_attribute where attrelid = 'public.staff_records'::regclass
      and attnum > 0 and not attisdropped) = array['id','tenant_id','user_id','invitation_id','first_name','last_name','status',
      'start_date','exit_date','weekly_hours','ifsg_certificate_date','ifsg_briefing_date','residence_copy_on_file',
      'employee_ct','employee_sensitive_ct','employment_ct','missing_fields','submitted_at','checked_at','checked_by',
      'exported_at','sensitive_deleted_at','created_at','updated_at','sensitive_delete_due','delete_due'],
    'staff_records columns changed';
  assert (select array_agg(attname::text order by attnum) from pg_attribute where attrelid = 'public.staff_record_events'::regclass
      and attnum > 0 and not attisdropped) = array['id','tenant_id','record_id','actor_user_id','actor_role','action','fields','created_at'],
    'staff_record_events columns changed';
  -- PostgREST with a member's or the service role's token: permission denied on the tables themselves.
  foreach r in array array['owner_a','emp_a','anon'] loop
    v := sr.as(r, 'select count(*)::text from public.staff_records');
    assert v = 'ERR:42501', r || ' read staff_records: ' || v;
    v := sr.as(r, 'select count(*)::text from public.staff_record_events');
    assert v = 'ERR:42501', r || ' read staff_record_events: ' || v;
  end loop;
  v := sr.svc('select count(*)::text from public.staff_records');
  assert v = 'ERR:42501', 'service_role read staff_records directly: ' || v;
  v := sr.svc($q$insert into public.staff_records(tenant_id,first_name,last_name) values ('f1000000-0000-4000-8000-00000000000a','X','Y') returning id::text$q$);
  assert v = 'ERR:42501', 'service_role inserted directly: ' || v;
  -- A member token cannot call the RPCs either.
  v := sr.as('owner_a', format('select public.list_staff_records_v1(%L,%L,%L)::text', sr.uid('owner_a'), 'f1000000-0000-4000-8000-00000000000a', 'admin_ui'));
  assert v = 'ERR:42501', 'member token called list: ' || v;
  raise notice 'PASS S-00 tables closed to anon/authenticated/service_role, RLS on, RPCs service-only, helpers internal, planned columns only';
end $$;

-- S-01 Usta never reaches personnel records (owner decision 3): no Usta area and no usta_role_matrix row for staff.
do $$ begin
  assert not exists (select 1 from public.usta_areas where area ~* '(staff|personal|personnel|employee|mitarbeiter|hr)'),
    'a Usta area for personnel exists';
  assert not exists (select 1 from public.usta_role_matrix where area ~* '(staff|personal|personnel|employee|mitarbeiter|hr)'),
    'a usta_role_matrix row for personnel exists';
  assert not exists (select 1 from public.tenant_usta_areas where area ~* '(staff|personal|personnel|employee|mitarbeiter|hr)'),
    'a tenant_usta_areas row for personnel exists';
  raise notice 'PASS S-01 no usta_areas, usta_role_matrix or tenant_usta_areas row for personnel records';
end $$;

-- S-02 create: owners and admins of an active restaurant only, never as AI; an existing member or nobody linked.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; r text; begin
  foreach r in array array['staff_a','kitchen_a','driver_a','cashier_a','emp_a','owner_b','member_b','newbie'] loop
    v := sr.create(r, a, 'X', 'Y');
    assert v = 'ERR:42501', r || ' created a record in A: ' || v;
  end loop;
  v := sr.create('owner_s', 'f1000000-0000-4000-8000-000000000005', 'X', 'Y');
  assert v = 'ERR:42501', 'suspended restaurant created: ' || v;
  v := sr.create('owner_a', a, 'X', 'Y', p_source => 'ai');
  assert v = 'ERR:42501:ai_refused', 'ai created: ' || v;
  v := sr.create('owner_a', a, 'X', 'Y', p_source => 'browser');
  assert v = 'ERR:22023', 'unknown source: ' || v;
  v := sr.create('owner_a', a, '  ', 'Y');
  assert v = 'ERR:22023:invalid_name', 'empty name: ' || v;
  v := sr.create('owner_a', a, 'X', 'Y', 'newbie');
  assert v = 'ERR:P0002:member_not_found', 'non-member linked: ' || v;
  v := sr.create('owner_a', a, 'X', 'Y', 'member_b');
  assert v = 'ERR:P0002:member_not_found', 'member of B linked in A: ' || v;
  assert not exists (select 1 from public.staff_records), 'refused creates stored a record';

  v := sr.create('owner_a', a, ' Emma ', 'Beispiel', 'emp_a');
  assert v not like 'ERR%', 'owner create: ' || v;
  assert v::jsonb->>'firstName' = 'Emma' and v::jsonb->>'status' = 'invited' and (v::jsonb->>'linked')::boolean
    and v::jsonb->>'email' = 'emp-a@example.invalid' and v::jsonb->>'weeklyHours' = '20.0', 'owner create result: ' || v;
  assert not (v::jsonb ? 'employeeCt') and not (v::jsonb ? 'employmentCt'), 'create returned envelopes';
  insert into sr.ids values ('emp_a', (v::jsonb->>'id')::uuid);
  v := sr.create('admin_a', a, 'Koch', 'Beispiel', 'emp_k');
  assert v not like 'ERR%', 'admin create: ' || v;
  insert into sr.ids values ('emp_k', (v::jsonb->>'id')::uuid);
  v := sr.create('owner_a', a, 'Again', 'Beispiel', 'emp_a');
  assert v = 'ERR:23505:already_has_record', 'second record for emp_a: ' || v;
  v := sr.create('owner_b', 'f1000000-0000-4000-8000-00000000000b', 'Bea', 'Andere', 'member_b');
  assert v not like 'ERR%', 'owner_b create: ' || v;
  insert into sr.ids values ('member_b', (v::jsonb->>'id')::uuid);
  assert (select array_agg(action || ':' || array_to_string(fields, '|') order by created_at) from public.staff_record_events
          where record_id = (select id from sr.ids where name = 'emp_a')) = array['created:first_name|last_name|start_date|weekly_hours'],
    'create event';
  raise notice 'PASS S-02 only owners/admins of an active restaurant create records, never as AI, members of this restaurant only';
end $$;

-- S-03 invitation: the record created with a team invitation is linked to the account that accepts it (no change to
-- the accept RPCs); an invitation of another restaurant is refused; a revoked one makes the record due for deletion.
do $$ declare v text; inv jsonb; a constant text := 'f1000000-0000-4000-8000-00000000000a'; rec uuid; begin
  inv := sr.svc(format($q$select public.create_tenant_invitation_v1(%L,%L,'newbie@example.invalid','cashier','admin_ui')::text$q$,
    sr.uid('owner_a'), a))::jsonb;
  assert inv ? 'token', 'invitation ' || inv;
  v := sr.create('owner_b', 'f1000000-0000-4000-8000-00000000000b', 'N', 'B', p_invitation => (inv->>'id')::uuid);
  assert v = 'ERR:P0002:invitation_invalid', 'invitation of A used in B: ' || v;
  v := sr.create('owner_a', a, 'Neu', 'Beispiel', p_invitation => (inv->>'id')::uuid);
  assert v not like 'ERR%' and not (v::jsonb->>'linked')::boolean, 'create with invitation: ' || v;
  rec := (v::jsonb->>'id')::uuid;
  insert into sr.ids values ('newbie', rec);
  v := sr.create('owner_a', a, 'Neu', 'Zwei', p_invitation => (inv->>'id')::uuid);
  assert v = 'ERR:23505:already_has_record', 'second record for one invitation: ' || v;
  v := sr.self_get('newbie', a);
  assert v = 'ERR:42501', 'invitee read before acceptance: ' || v;
  v := sr.svc(format($q$select public.accept_tenant_invitation_for_user_v1(%L,%L,'admin_ui')->>'role'$q$, inv->>'token', sr.uid('newbie')));
  assert v = 'cashier', 'accept: ' || v;
  assert (select user_id from public.staff_records where id = rec) = sr.uid('newbie'), 'record not linked on acceptance';
  assert exists (select 1 from public.staff_record_events where record_id = rec and action = 'edited' and fields = '{user_id}'
    and actor_user_id = sr.uid('newbie') and actor_role = 'cashier'), 'link event';
  v := sr.self_get('newbie', a);
  assert (v::jsonb->>'id')::uuid = rec, 'invitee reads his record after acceptance: ' || v;

  inv := sr.svc(format($q$select public.create_tenant_invitation_v1(%L,%L,'gone@example.invalid','cashier','admin_ui')::text$q$,
    sr.uid('owner_a'), a))::jsonb;
  v := sr.create('owner_a', a, 'Weg', 'Beispiel', p_invitation => (inv->>'id')::uuid);
  rec := (v::jsonb->>'id')::uuid;
  insert into sr.ids values ('gone', rec);
  v := sr.as('owner_a', format($q$select public.revoke_tenant_invitation_v1(%L,%L,'admin_ui')::text$q$, a, inv->>'id'));
  assert v not like 'ERR%', 'revoke: ' || v;
  assert (select delete_due from public.staff_records where id = rec) = (current_date + interval '6 months')::date
    and (select user_id from public.staff_records where id = rec) is null, 'revoked invitation: delete_due';
  assert (select count(*) from public.staff_record_events where record_id = rec and action = 'edited' and fields = '{delete_due}'
    and actor_user_id = sr.uid('owner_a') and actor_role = 'owner') = 1, 'revoke event';
  raise notice 'PASS S-03 acceptance links the record to the accepting account; revoked invitation sets delete_due +6 months';
end $$;

-- S-04 self: every role reaches only the record linked to its own account; nobody else's, no other restaurant,
-- never as AI. The employee never gets the owner's part. Plaintext and values are refused in envelopes and logs.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; r text; begin
  v := sr.self_get('emp_a', a);
  assert (v::jsonb->>'id')::uuid = (select id from sr.ids where name = 'emp_a') and (v::jsonb->>'linked')::boolean, 'emp_a own: ' || v;
  assert v::jsonb ? 'employeeCt' and v::jsonb ? 'employeeSensitiveCt' and not (v::jsonb ? 'employmentCt'), 'self envelopes: ' || v;
  v := sr.self_get('emp_k', a);
  assert (v::jsonb->>'id')::uuid = (select id from sr.ids where name = 'emp_k'), 'emp_k own: ' || v;
  foreach r in array array['owner_a','admin_a','staff_a','kitchen_a','driver_a','cashier_a'] loop
    v := sr.self_get(r, a);
    assert v = '{"linked": false}', r || ' self without record: ' || v;
  end loop;
  v := sr.self_get('member_b', a);
  assert v = 'ERR:42501', 'member of B read in A: ' || v;
  v := sr.self_get('emp_a', 'f1000000-0000-4000-8000-00000000000b');
  assert v = 'ERR:42501', 'emp_a read in B: ' || v;
  v := sr.self_get('emp_a', a, 'ai');
  assert v = 'ERR:42501:ai_refused', 'ai self read: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp'), sr.ct('sens'), p_source => 'ai');
  assert v = 'ERR:42501:ai_refused', 'ai self save: ' || v;
  v := sr.self_save('member_b', a, sr.ct('emp'), sr.ct('sens'));
  assert v = 'ERR:42501', 'member of B saved in A: ' || v;
  v := sr.self_save('cashier_a', a, sr.ct('emp'), sr.ct('sens'));
  assert v = 'ERR:P0002:record_not_found', 'cashier without record saved: ' || v;
  v := sr.self_save('emp_a', a, 'DE89370400440532013000', null);
  assert v = 'ERR:22023:invalid_envelope', 'plaintext IBAN as envelope: ' || v;
  v := sr.self_save('emp_a', a, '{"taxId":"12345678901"}', null);
  assert v = 'ERR:22023:invalid_envelope', 'plaintext JSON as envelope: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp'), null, p_fields => '{DE89370400440532013000}');
  assert v = 'ERR:22023:invalid_field_names', 'value as field name: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp'), null, p_fields => '{12345678901}');
  assert v = 'ERR:22023:invalid_field_names', 'number as field name: ' || v;
  begin
    update public.staff_records set employee_ct = 'Max Mustermann, Hauptstr. 1' where id = (select id from sr.ids where name = 'emp_a');
    assert false, 'plaintext stored in employee_ct';
  exception when check_violation then null; end;

  v := sr.self_save('emp_a', a, sr.ct('emp1'), sr.ct('sens1'));
  assert v::jsonb->>'status' = 'in_progress', 'draft: ' || v;
  assert (select (employee_ct, employee_sensitive_ct) = (sr.ct('emp1'), sr.ct('sens1')) from public.staff_records
          where id = (select id from sr.ids where name = 'emp_a')), 'envelopes stored';
  v := sr.self_save('emp_a', a, null, null);
  assert (select (employee_ct, employee_sensitive_ct) = (sr.ct('emp1'), sr.ct('sens1')) from public.staff_records
          where id = (select id from sr.ids where name = 'emp_a')), 'null envelope cleared the stored one';
  assert (select employee_ct from public.staff_records where id = (select id from sr.ids where name = 'emp_k')) is null,
    'emp_a wrote into emp_k';
  raise notice 'PASS S-04 an employee reaches only his own record (any role), not in another restaurant, never as AI; plaintext refused';
end $$;

-- S-05 owner/admin RPCs: kitchen, cashier, staff, driver (and the employee) are refused on every one of them, so are
-- another restaurant's owner, a suspended restaurant and source 'ai' (even for the owner).
do $$ declare v text; t text; r text; a constant text := 'f1000000-0000-4000-8000-00000000000a';
  rec uuid := (select id from sr.ids where name = 'emp_a'); tmpl text[] := array[
    'select public.list_staff_records_v1(%1$L,%2$L,%4$L)::text',
    'select public.staff_record_for_manager_v1(%1$L,%2$L,%3$L,null,%4$L)::text',
    'select public.save_staff_record_employment_v1(%1$L,%2$L,%3$L,''A'',''B'',null,null,null,false,null,''{}'',''{}'',%4$L)::text',
    'select public.set_staff_record_status_v1(%1$L,%2$L,%3$L,''checked'',%4$L)::text',
    'select public.staff_record_exit_v1(%1$L,%2$L,%3$L,''2026-12-31'',%4$L)::text',
    'select public.delete_staff_record_sensitive_v1(%1$L,%2$L,%3$L,%4$L)::text',
    'select public.delete_staff_record_v1(%1$L,%2$L,%3$L,%4$L)::text',
    'select public.export_staff_records_v1(%1$L,%2$L,array[%3$L]::uuid[],''{}'',%4$L)::text',
    'select public.staff_record_events_v1(%1$L,%2$L,%3$L,%4$L)::text'];
  before int := (select count(*) from public.staff_record_events); snap jsonb := (select to_jsonb(s) from public.staff_records s where id = rec); begin
  foreach t in array tmpl loop
    foreach r in array array['staff_a','kitchen_a','driver_a','cashier_a','emp_a','emp_k','owner_b','member_b','newbie'] loop
      v := sr.svc(format(t, sr.uid(r), a, rec, 'admin_ui'));
      assert v = 'ERR:42501', r || ' passed ' || t || ': ' || v;
    end loop;
    v := sr.svc(format(t, sr.uid('owner_a'), a, rec, 'ai'));
    assert v = 'ERR:42501:ai_refused', 'owner as ai passed ' || t || ': ' || v;
    v := sr.svc(format(t, sr.uid('admin_a'), a, rec, 'ai'));
    assert v = 'ERR:42501:ai_refused', 'admin as ai passed ' || t || ': ' || v;
    v := sr.svc(format(t, sr.uid('owner_s'), 'f1000000-0000-4000-8000-000000000005', rec, 'admin_ui'));
    assert v = 'ERR:42501', 'suspended owner passed ' || t || ': ' || v;
    v := sr.svc(format(t, null, a, rec, 'admin_ui'));
    assert v = 'ERR:42501', 'no actor passed ' || t || ': ' || v;
    -- Another restaurant's owner in his own restaurant does not find A's record.
    if t not like '%list_staff_records%' then
      v := sr.svc(format(t, sr.uid('owner_b'), 'f1000000-0000-4000-8000-00000000000b', rec, 'admin_ui'));
      assert v = 'ERR:P0002:record_not_found', 'owner_b reached A''s record through B with ' || t || ': ' || v;
    end if;
  end loop;
  assert (select count(*) from public.staff_record_events) = before, 'a refused call wrote an event';
  assert (select to_jsonb(s) from public.staff_records s where id = rec) = snap, 'a refused call changed the record';
  v := sr.svc(format('select public.list_staff_records_v1(%L,%L,%L)::text', sr.uid('owner_b'), 'f1000000-0000-4000-8000-00000000000b', 'admin_ui'));
  assert jsonb_array_length(v::jsonb) = 1 and v::jsonb->0->>'firstName' = 'Bea', 'owner_b list shows only B: ' || v;
  assert (select count(*) from public.staff_record_events) = before + 1, 'list call did not write exactly one event';
  raise notice 'PASS S-05 kitchen, cashier, staff, driver, other restaurants, suspended restaurants and ai refused on every manager RPC';
end $$;

-- S-06 owner/admin read, edit and check: the list carries no envelope; the detail read and every change are logged
-- with field names only; a change by the employee after Geprüft goes back to 'submitted'.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; rec uuid := (select id from sr.ids where name = 'emp_a'); begin
  v := sr.svc(format('select public.list_staff_records_v1(%L,%L,%L)::text', sr.uid('admin_a'), a, 'admin_ui'));
  assert jsonb_array_length(v::jsonb) = 4, 'list A: ' || v;
  assert v not like '%Ct"%' and v not like '%v1.k1.%', 'list returned an envelope: ' || v;
  assert (select count(*) from public.staff_record_events where tenant_id = a::uuid and record_id is null and action = 'list_viewed'
    and actor_user_id = sr.uid('admin_a') and actor_role = 'admin' and fields = '{}') = 1, 'list_viewed event';
  v := sr.manager_get('owner_a', a, rec);
  assert v::jsonb->>'employeeCt' = sr.ct('emp1') and v::jsonb->>'employeeSensitiveCt' = sr.ct('sens1') and v::jsonb ? 'employmentCt', 'detail: ' || v;
  assert exists (select 1 from public.staff_record_events where record_id = rec and action = 'viewed' and actor_user_id = sr.uid('owner_a')
    and fields = '{employee_ct,employee_sensitive_ct,employment_ct}'), 'viewed event';
  v := sr.svc(format('select public.staff_record_for_manager_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, '{taxId,iban}', 'admin_ui'));
  assert exists (select 1 from public.staff_record_events where record_id = rec and action = 'viewed' and actor_user_id = sr.uid('admin_a')
    and actor_role = 'admin' and fields = '{taxId,iban}'), 'viewed event with the shown fields';
  v := sr.employment_save('admin_a', a, rec, 'not-an-envelope');
  assert v = 'ERR:22023:invalid_envelope', 'plaintext employment: ' || v;
  v := sr.employment_save('admin_a', a, rec, sr.ct('job1'));
  assert v::jsonb->>'weeklyHours' = '25.0' and (v::jsonb->>'residenceCopyOnFile')::boolean and v::jsonb->>'status' = 'in_progress', 'employment: ' || v;
  assert (select employment_ct from public.staff_records where id = rec) = sr.ct('job1'), 'employment stored';
  v := sr.svc(format('select public.set_staff_record_status_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'checked', 'admin_ui'));
  assert v = 'ERR:55000:invalid_status_change', 'checked before submit: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp2'), null, true);
  assert v::jsonb->>'status' = 'submitted' and v::jsonb->>'submittedAt' is not null, 'submit: ' || v;
  v := sr.svc(format('select public.set_staff_record_status_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, 'checked', 'admin_ui'));
  assert v::jsonb->>'status' = 'checked' and v::jsonb->>'checkedAt' is not null, 'checked: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp3'), null);
  assert v::jsonb->>'status' = 'submitted' and v::jsonb->>'checkedAt' is null, 'change after check: ' || v;
  -- One block is one transaction (one created_at), so compare the actions as a sorted list.
  assert (select array_agg(action order by action) from public.staff_record_events where record_id = rec and action <> 'viewed')
    = array['checked','created','edited','edited','edited','edited','edited','submitted'], 'events: '
      || (select string_agg(action, ',' order by action) from public.staff_record_events where record_id = rec and action <> 'viewed');
  raise notice 'PASS S-06 list without envelopes, reads and changes logged by field name, status submitted/checked/back';
end $$;

-- S-07 exit and deletion (owner decision 4): the record counts as exited only from the exit date on. The short-retention
-- part (bank, residence title and copy flag, church tax, children, emergency contact = employee_sensitive_ct) is cleared
-- from exit + 3 months; the whole record from the end of the 6th calendar year after exit (owner only). The rest stays
-- until then.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; rec uuid := (select id from sr.ids where name = 'emp_a');
  k uuid := (select id from sr.ids where name = 'emp_k'); row_before public.staff_records; row_after public.staff_records;
  y int := extract(year from current_date)::int; begin
  v := sr.svc(format('select public.delete_staff_record_sensitive_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v = 'ERR:55000:not_exited', 'sensitive deletion before exit: ' || v;
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec,
    (select start_date - 1 from public.staff_records where id = rec), 'admin_ui'));
  assert v = 'ERR:22023:invalid_exit_date', 'exit before start: ' || v;
  update public.staff_records set start_date = make_date(y - 1, 1, 1) where id = rec;
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, make_date(y, 12, 31), 'admin_ui'));
  assert v::jsonb->>'sensitiveDeleteDue' = make_date(y + 1, 3, 31)::text
    and v::jsonb->>'deleteDue' = make_date(y + 6, 12, 31)::text, 'exit: ' || v;
  -- A future exit date (notice given): the employee still works there and can still save.
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, current_date + 1, 'admin_ui'));
  assert v::jsonb->>'status' = 'submitted' and v::jsonb->>'exitDate' = (current_date + 1)::text
    and v::jsonb->>'sensitiveDeleteDue' = (current_date + 1 + interval '3 months')::date::text, 'exit tomorrow: ' || v;
  v := sr.svc(format('select public.list_staff_records_v1(%L,%L,%L)::text', sr.uid('owner_a'), a, 'admin_ui'));
  assert (select e->>'status' from jsonb_array_elements(v::jsonb) e where (e->>'id')::uuid = rec) = 'submitted', 'list before exit: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp4'), null);
  assert v not like 'ERR%' and v::jsonb->>'status' = 'submitted', 'employee refused before the exit date: ' || v;
  v := sr.svc(format('select public.delete_staff_record_sensitive_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v = 'ERR:55000:not_exited', 'sensitive deletion before the exit date: ' || v;
  -- Exit today: exited, read-only for the employee, no status change, the sensitive part not yet due.
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, current_date, 'admin_ui'));
  assert v::jsonb->>'status' = 'exited', 'exit today: ' || v;
  v := sr.manager_get('owner_a', a, rec);
  assert v::jsonb->>'status' = 'exited', 'detail after exit: ' || v;
  v := sr.self_save('emp_a', a, sr.ct('emp5'), null);
  assert v = 'ERR:55000:record_exited', 'employee saved after exit: ' || v;
  v := sr.svc(format('select public.set_staff_record_status_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'in_progress', 'admin_ui'));
  assert v = 'ERR:55000:invalid_status_change', 'status change after exit: ' || v;
  v := sr.svc(format('select public.delete_staff_record_sensitive_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v = 'ERR:55000:not_due', 'sensitive deletion before due: ' || v;
  -- Exit 3 months and a day ago: the sensitive part is due, the rest not before the end of the 6th year.
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec,
    (current_date - interval '3 months' - interval '1 day')::date, 'admin_ui'));
  assert (v::jsonb->>'sensitiveDeleteDue')::date < current_date and (v::jsonb->>'deleteDue')::date >= make_date(y + 5, 12, 31), 'past exit: ' || v;
  select * into row_before from public.staff_records where id = rec;
  assert row_before.employee_sensitive_ct is not null and row_before.residence_copy_on_file, 'fixture: sensitive part present';
  v := sr.svc(format('select public.delete_staff_record_sensitive_v1(%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, 'admin_ui'));
  assert v not like 'ERR%', 'sensitive deletion: ' || v;
  select * into row_after from public.staff_records where id = rec;
  assert row_after.employee_sensitive_ct is null and not row_after.residence_copy_on_file and row_after.sensitive_deleted_at is not null,
    'sensitive part not cleared';
  assert (row_after.employee_ct, row_after.employment_ct, row_after.first_name, row_after.last_name, row_after.start_date,
          row_after.exit_date, row_after.weekly_hours, row_after.ifsg_certificate_date, row_after.ifsg_briefing_date)
     = (row_before.employee_ct, row_before.employment_ct, row_before.first_name, row_before.last_name, row_before.start_date,
          row_before.exit_date, row_before.weekly_hours, row_before.ifsg_certificate_date, row_before.ifsg_briefing_date),
    'sensitive deletion touched the long-retention part';
  assert exists (select 1 from public.staff_record_events where record_id = rec and action = 'sensitive_deleted'
    and fields = '{employee_sensitive_ct,residence_copy_on_file}'), 'sensitive_deleted event';
  v := sr.svc(format('select public.delete_staff_record_sensitive_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v not like 'ERR%' and (select count(*) from public.staff_record_events where record_id = rec and action = 'sensitive_deleted') = 1,
    'second sensitive deletion: ' || v;
  assert (select count(*) from public.staff_record_events where record_id = rec and action = 'viewed' and fields = '{}'
    and actor_user_id = sr.uid('owner_a')) = 1, 'second sensitive deletion not logged as viewed';
  v := sr.employment_save('owner_a', a, rec, sr.ct('job2'));
  assert v = 'ERR:55000:sensitive_deleted', 'edit after sensitive deletion: ' || v;
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, current_date - 30, 'admin_ui'));
  assert v = 'ERR:55000:sensitive_deleted', 'exit date changed after sensitive deletion: ' || v;
  v := sr.svc(format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v = 'ERR:55000:not_due', 'final deletion before the end of the 6th year: ' || v;

  -- emp_k left 7 calendar years ago: the end of the 6th year after exit (31.12. of last year) has passed.
  update public.staff_records set start_date = make_date(y - 8, 1, 1), employee_ct = sr.ct('k1'), employee_sensitive_ct = sr.ct('k2') where id = k;
  v := sr.svc(format('select public.staff_record_exit_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, k, make_date(y - 7, 6, 30), 'admin_ui'));
  assert v::jsonb->>'deleteDue' = make_date(y - 1, 12, 31)::text, 'exit 7 years ago: ' || v;
  v := sr.svc(format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', sr.uid('admin_a'), a, k, 'admin_ui'));
  assert v = 'ERR:42501:owner_only', 'admin deleted finally: ' || v;
  v := sr.svc(format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, k, 'admin_ui'));
  assert (v::jsonb->>'deleted')::boolean, 'final deletion: ' || v;
  assert not exists (select 1 from public.staff_records where id = k), 'record still there';
  assert not exists (select 1 from public.staff_record_events where record_id = k), 'log of the deleted record still there';
  assert (select count(*) from public.staff_record_events where record_id is null and action = 'deleted' and fields = '{}'
    and actor_user_id = sr.uid('owner_a')) = 1, 'deleted proof event';
  v := sr.self_get('emp_k', a);
  assert v = '{"linked": false}', 'employee still linked after deletion: ' || v;

  -- A record still 'invited' (nothing entered by the employee) can be deleted any time, e.g. the revoked invitation.
  v := sr.svc(format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, (select id from sr.ids where name = 'gone'), 'admin_ui'));
  assert (v::jsonb->>'deleted')::boolean, 'deleting an invited record: ' || v;
  raise notice 'PASS S-07 exit sets the due dates; sensitive deletion clears exactly the short-retention part; final deletion owner-only when due';
end $$;

-- S-08 export for the tax advisor: owner/admin, the records with envelopes, logged as 'exported' with the field names;
-- reading the Verlauf is logged as 'events_viewed'.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; rec uuid := (select id from sr.ids where name = 'newbie'); begin
  v := sr.svc(format('select public.export_staff_records_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a,
    array[rec, (select id from sr.ids where name = 'member_b')], '{lastName,taxId}', 'admin_ui'));
  assert v = 'ERR:P0002:record_not_found', 'export with a record of B: ' || v;
  v := sr.svc(format('select public.export_staff_records_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, '{}', '{lastName}', 'admin_ui'));
  assert v = 'ERR:22023:invalid_records', 'empty export: ' || v;
  v := sr.svc(format('select public.export_staff_records_v1(%L,%L,%L,%L,%L)::text', sr.uid('owner_a'), a, array[rec, rec], '{lastName,taxId}', 'admin_ui'));
  assert jsonb_array_length(v::jsonb) = 1 and v::jsonb->0 ? 'employeeCt' and v::jsonb->0 ? 'employmentCt', 'export: ' || v;
  assert (select exported_at from public.staff_records where id = rec) is not null, 'exported_at';
  assert (select count(*) from public.staff_record_events where record_id = rec and action = 'exported' and fields = '{lastName,taxId}') = 1, 'exported event';
  v := sr.svc(format('select public.staff_record_events_v1(%L,%L,%L,%L)::text', sr.uid('admin_a'), a, rec, 'admin_ui'));
  assert v::jsonb->0->>'action' = 'exported' and v::jsonb->0->>'actorEmail' = 'owner-a@example.invalid', 'Verlauf: ' || v;
  assert (select count(*) from public.staff_record_events where record_id = rec and action = 'events_viewed' and fields = '{}'
    and actor_user_id = sr.uid('admin_a') and actor_role = 'admin') = 1, 'events_viewed event';
  v := sr.svc(format('select public.staff_record_events_v1(%L,%L,%L,%L)::text', sr.uid('owner_a'), a, rec, 'admin_ui'));
  assert v::jsonb @> '[{"action":"events_viewed"}]', 'Verlauf shows the earlier read: ' || v;
  raise notice 'PASS S-08 export returns the records with envelopes, sets exported_at and logs field names';
end $$;

-- S-09 the access log never carries values and stays out of the general audit timeline.
do $$ begin
  assert not exists (select 1 from public.staff_record_events e, unnest(e.fields) f where f !~ '^[a-z][A-Za-z0-9_.]{0,63}$'), 'a value in the log';
  assert not exists (select 1 from public.staff_record_events e, unnest(e.fields) f where f like '%v1.k1.%' or f ~ '[0-9]{6}'), 'ciphertext or number in the log';
  assert not exists (select 1 from public.tenant_admin_audit_events where action ~* 'staff' or target in (select id::text from public.staff_records)),
    'personnel events in tenant_admin_audit_events';
  begin
    insert into public.staff_record_events(tenant_id, record_id, action, fields)
    values ('f1000000-0000-4000-8000-00000000000a', (select id from sr.ids where name = 'newbie'), 'viewed', '{"Max Mustermann"}');
    assert false, 'a value was logged';
  exception when check_violation then null; end;
  raise notice 'PASS S-09 the log holds field names only and stays out of tenant_admin_audit_events';
end $$;

-- S-10 status for the navigation (202611053001_staff_record_status_self.sql): the app start asks only whether the
-- account has its own record and its status. No envelope, no other column, and no event: the Verlauf shows 'viewed'
-- only when the form is really opened (staff_record_for_self_v1). Same caller checks as the other self RPCs.
do $$ declare v text; a constant text := 'f1000000-0000-4000-8000-00000000000a'; r text; n bigint;
  rec uuid := (select id from sr.ids where name = 'emp_a'); s date; e date; begin
  n := (select count(*) from public.staff_record_events);
  v := sr.self_status('emp_a', a);
  assert v::jsonb = jsonb_build_object('linked', true, 'status',
      (select public.staff_record_status(x) from public.staff_records x where x.id = rec)), 'emp_a status: ' || v;
  foreach r in array array['owner_a','admin_a','staff_a','kitchen_a','driver_a','cashier_a','emp_k'] loop
    v := sr.self_status(r, a);
    assert v = '{"linked": false}', r || ' status without record: ' || v;
  end loop;
  v := sr.self_status('member_b', a);
  assert v = 'ERR:42501', 'member of B asked in A: ' || v;
  v := sr.self_status('emp_a', 'f1000000-0000-4000-8000-00000000000b');
  assert v = 'ERR:42501', 'emp_a asked in B: ' || v;
  v := sr.self_status('owner_s', 'f1000000-0000-4000-8000-000000000005');
  assert v = 'ERR:42501', 'suspended restaurant: ' || v;
  v := sr.self_status('emp_a', a, 'ai');
  assert v = 'ERR:42501:ai_refused', 'ai status: ' || v;
  v := sr.self_status('emp_a', a, 'browser');
  assert v = 'ERR:22023', 'unknown source: ' || v;
  v := sr.as('emp_a', format('select public.staff_record_status_for_self_v1(%L,%L,%L)::text', sr.uid('emp_a'), a, 'admin_ui'));
  assert v = 'ERR:42501', 'member token called the status RPC: ' || v;
  assert (select count(*) from public.staff_record_events) = n, 'the status question wrote an event';

  -- 'exited' from the exit date on, the stored status before it.
  select start_date, exit_date into s, e from public.staff_records where id = rec;
  update public.staff_records set start_date = current_date - 30, exit_date = current_date where id = rec;
  v := sr.self_status('emp_a', a);
  assert v::jsonb->>'status' = 'exited', 'exit date reached: ' || v;
  update public.staff_records set exit_date = current_date + 30 where id = rec;
  v := sr.self_status('emp_a', a);
  assert v::jsonb->>'status' = (select status from public.staff_records where id = rec), 'future exit date: ' || v;
  update public.staff_records set start_date = s, exit_date = e where id = rec;
  assert (select count(*) from public.staff_record_events) = n, 'the status question wrote an event';

  -- Opening the form still logs the view.
  v := sr.self_get('emp_a', a);
  assert v::jsonb ? 'employeeCt', 'self read: ' || v;
  assert (select count(*) from public.staff_record_events) = n + 1
    and exists (select 1 from public.staff_record_events where record_id = rec and action = 'viewed'
                and actor_user_id = sr.uid('emp_a') and created_at = now()), 'the real view is no longer logged';
  raise notice 'PASS S-10 the navigation status has linked and status only, writes no event; the real view is still logged';
end $$;

-- S-11 Arbeitsvertrag (202611231901): the owner's name sits in a table closed to every Data API role; the two RPCs are
-- service-role only, for owners and admins of an active restaurant, never for 'ai' or another restaurant; name and
-- address come from tenants; the name is trimmed, cleared by '' and refused when too long or with control characters.
-- No staff_record_events row: the contract's view of the employee's values is logged by staff_record_for_manager_v1.
do $$ declare a text := 'f1000000-0000-4000-8000-00000000000a'; b text := 'f1000000-0000-4000-8000-00000000000b';
  r text; p text; f text; v text; n bigint;
  get_sql text := 'select public.staff_employer_v1(%L,%L,%L)::text';
  save_sql text := 'select public.save_staff_employer_v1(%L,%L,%L,%L)::text'; begin
  assert (select relrowsecurity from pg_class where oid = 'public.staff_employer_details'::regclass), 'RLS off on staff_employer_details';
  foreach r in array array['anon','authenticated','service_role'] loop
    foreach p in array array['select','insert','update','delete','truncate','references','trigger'] loop
      assert not has_table_privilege(r, 'public.staff_employer_details', p), r || ' may ' || p || ' staff_employer_details';
    end loop;
    assert not has_any_column_privilege(r, 'public.staff_employer_details', 'select'), r || ' has a column grant';
    assert not has_function_privilege(r, 'public.staff_employer_json(uuid)', 'execute'), r || ' may execute staff_employer_json';
  end loop;
  foreach f in array array['public.staff_employer_v1(uuid,uuid,text)','public.save_staff_employer_v1(uuid,uuid,text,text)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may execute ' || f;
    assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated may execute ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'service_role may not execute ' || f;
  end loop;
  assert not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tenants' and column_name ~ 'owner'),
    'the owner name must not sit in the anonymously readable tenants row';

  n := (select count(*) from public.staff_record_events);
  update public.tenants set address_line1 = 'Testweg 1', address_line2 = ' ', postal_code = '12345', city = 'Teststadt' where id = a::uuid;
  v := sr.svc(format(get_sql, sr.uid('owner_a'), a, 'admin_ui'));
  assert v::jsonb = jsonb_build_object('name', 'SR Restaurant A', 'ownerName', null, 'addressLine1', 'Testweg 1', 'addressLine2', null,
    'postalCode', '12345', 'city', 'Teststadt'), 'owner read without a name: ' || v;
  v := sr.svc(format(save_sql, sr.uid('admin_a'), a, '  Erika Beispiel ', 'admin_ui'));
  assert v::jsonb->>'ownerName' = 'Erika Beispiel', 'admin saves the name: ' || v;
  assert (select updated_by from public.staff_employer_details where tenant_id = a::uuid) = sr.uid('admin_a'), 'updated_by';
  v := sr.svc(format(get_sql, sr.uid('owner_a'), a, 'api'));
  assert v::jsonb->>'ownerName' = 'Erika Beispiel', 'owner reads the name: ' || v;
  v := sr.svc(format(get_sql, sr.uid('owner_b'), b, 'admin_ui'));
  assert v::jsonb->>'ownerName' is null and v::jsonb->>'name' = 'SR Restaurant B', 'restaurant B sees its own (empty) name: ' || v;

  foreach r in array array['staff_a','kitchen_a','driver_a','cashier_a','emp_a','owner_b','member_b','newbie'] loop
    v := sr.svc(format(get_sql, sr.uid(r), a, 'admin_ui'));
    assert v = 'ERR:42501', r || ' read the employer details: ' || v;
    v := sr.svc(format(save_sql, sr.uid(r), a, 'Fremder Name', 'admin_ui'));
    assert v = 'ERR:42501', r || ' saved the employer details: ' || v;
  end loop;
  v := sr.svc(format(get_sql, sr.uid('owner_a'), a, 'ai'));
  assert v = 'ERR:42501:ai_refused', 'ai read: ' || v;
  v := sr.svc(format(save_sql, sr.uid('owner_a'), a, 'KI', 'ai'));
  assert v = 'ERR:42501:ai_refused', 'ai save: ' || v;
  v := sr.svc(format(get_sql, sr.uid('owner_s'), 'f1000000-0000-4000-8000-000000000005', 'admin_ui'));
  assert v = 'ERR:42501', 'suspended restaurant: ' || v;
  v := sr.as('owner_a', format(get_sql, sr.uid('owner_a'), a, 'admin_ui'));
  assert v = 'ERR:42501', 'member token called the RPC: ' || v;
  v := sr.as('anon', format(save_sql, sr.uid('owner_a'), a, 'X', 'admin_ui'));
  assert v = 'ERR:42501', 'anon called the RPC: ' || v;
  assert (select owner_name from public.staff_employer_details where tenant_id = a::uuid) = 'Erika Beispiel', 'a refused call changed the name';

  v := sr.svc(format(save_sql, sr.uid('owner_a'), a, repeat('x', 101), 'admin_ui'));
  assert v = 'ERR:22023:invalid_owner_name', 'too long: ' || v;
  v := sr.svc(format(save_sql, sr.uid('owner_a'), a, E'Erika\nBeispiel', 'admin_ui'));
  assert v = 'ERR:22023:invalid_owner_name', 'control character: ' || v;
  v := sr.svc(format(save_sql, sr.uid('owner_a'), a, '', 'admin_ui'));
  assert v::jsonb->>'ownerName' is null and not exists (select 1 from public.staff_employer_details where tenant_id = a::uuid), 'empty clears: ' || v;
  assert (select count(*) from public.staff_record_events) = n, 'the employer details wrote a staff_record_events row';
  update public.tenants set address_line1 = null, address_line2 = null, postal_code = null, city = null where id = a::uuid;
  raise notice 'PASS S-11 Arbeitsvertrag employer details: closed table, owner/admin of an active restaurant only, ai refused, validated, no personnel event';
end $$;
