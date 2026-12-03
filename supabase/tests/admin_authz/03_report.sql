-- Runs every case of 02_cases.sql and prints PASS/FAIL lines; raises at the end when any case failed.
\set ON_ERROR_STOP on
set client_min_messages = notice;
do $$ declare c aa.cases; v text; n_fail int := 0; n int := 0; begin
  for c in select * from aa.cases order by id loop
    v := aa.try(c.actor, c.sql); n := n + 1;
    if v = c.expect then raise notice 'PASS % % (%)', c.id, c.title, c.actor;
    else n_fail := n_fail + 1; raise notice 'FAIL % % (%): expected % got %', c.id, c.title, c.actor, c.expect, v;
    end if;
  end loop;
  raise notice 'SUMMARY cases=% fail=%', n, n_fail;
  if n_fail > 0 then raise exception '% case(s) failed', n_fail; end if;
end $$;
