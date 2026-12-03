-- DEV-004 harness: runs one SQL statement as a PostgREST-like caller (role + JWT claims) and
-- returns its scalar result or 'ERR:<sqlstate> <message>'. Every case is rolled back.
\set ON_ERROR_STOP on

-- Sets role and request.jwt.* the way PostgREST does. The legacy request.jwt.claim.sub is set too,
-- because this image's auth.uid() reads it while hosted Supabase reads request.jwt.claims.
create function dev004.become(p_actor text) returns void language plpgsql as $$
declare u dev004.actors; v_claims jsonb; v_role text;
begin
 if p_actor = 'postgres' then return; end if;
 if p_actor in ('anon','service') then
  v_role := case p_actor when 'anon' then 'anon' else 'service_role' end;
  v_claims := jsonb_build_object('iss','supabase','role',v_role);
  perform set_config('request.jwt.claim.sub','',true);
 else
  select * into strict u from dev004.actors where key = p_actor;
  v_role := 'authenticated';
  v_claims := jsonb_build_object('iss','supabase','sub',u.id,'aud','authenticated','role','authenticated',
   'email',u.email,'app_metadata',jsonb_build_object('provider','email'),'user_metadata','{}'::jsonb,'is_anonymous',false);
  perform set_config('request.jwt.claim.sub',u.id::text,true);
 end if;
 perform set_config('request.jwt.claims',v_claims::text,true);
 perform set_config('request.jwt.claim.role',v_role,true);
 execute format('set local role %I',v_role);
end $$;

-- Runs p_sql as p_actor and keeps its effects (for multi-step scenarios); errors are contained.
create function dev004.step(p_actor text,p_sql text) returns text language plpgsql as $$
declare v text; n bigint;
begin
 begin
  perform dev004.become(p_actor);
  if p_sql ~* '^\s*(with|select|values|table)\M' or p_sql ~* '\mreturning\M' then
   execute p_sql into v;
  else -- DDL / DML without RETURNING: report the affected row count
   execute p_sql; get diagnostics n = row_count; v := n::text;
  end if;
  execute 'reset role';
  perform set_config('request.jwt.claims','',true);
  perform set_config('request.jwt.claim.sub','',true);
  return coalesce(v,'<null>');
 exception when others then
  return 'ERR:'||sqlstate||' '||left(regexp_replace(sqlerrm,'\s+',' ','g'),110);
 end;
end $$;

-- Scenario setup step that must succeed; raises so a broken setup can never look like a PASS.
create function dev004.must(p_actor text,p_sql text,p_result text default null) returns text language plpgsql as $$
declare v text := dev004.step(p_actor,p_sql);
begin
 if v like 'ERR:%' or v is distinct from coalesce(p_result,v) then
  raise exception 'scenario step as % returned %',p_actor,v;
 end if;
 return v;
end $$;

-- Runs one case and rolls all of its effects back.
create function dev004.run_case(p_actor text,p_sql text) returns text language plpgsql as $$
begin
 begin
  raise exception using errcode='DV004',message=dev004.step(p_actor,p_sql);
 exception when sqlstate 'DV004' then return sqlerrm;
  when others then return 'ERR:'||sqlstate||' '||sqlerrm;
 end;
end $$;

create table dev004.cases(
 id text primary key,
 grp text not null,         -- matrix | customer | rpc | storefront | xlink | payment | rbac | catalog
 actor text not null,
 sql text not null,
 expect text not null,      -- ALLOW | NONE | ZERO | DENY | DUP | PRIV or a regex
 gate boolean not null default true,  -- false = advisory
 finding text,              -- DEV-004 finding id this case covers (docs/security/DEV-004-TENANT-ISOLATION.md)
 title text,
 pending text);             -- owned by another package: a failure prints PEND and does not fail the run

create function dev004.expect_re(p text) returns text language sql immutable as $$
 select case p
  when 'ALLOW' then '^[1-9][0-9]*$'          -- rows returned/affected
  when 'NONE'  then '^(0$|ERR:42501)'        -- filtered by RLS or rejected by RLS/privilege
  when 'ZERO'  then '^0$'
  when 'DENY'  then '^ERR:42501'
  when 'DUP'   then '^ERR:23505'             -- insert passed RLS, hit the fixture primary key
  when 'PRIV'  then '^ERR:42501 permission denied'
  else p end $$;

create table dev004.results(id text primary key, outcome text, pass boolean);

create function dev004.run_all() returns void language plpgsql as $$
declare c dev004.cases; o text;
begin
 delete from dev004.results;
 for c in select * from dev004.cases order by grp,id loop
  o := dev004.run_case(c.actor,c.sql);
  insert into dev004.results values(c.id,o,o ~ dev004.expect_re(c.expect));
 end loop;
end $$;
