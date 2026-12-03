-- DEV-004: run every case and print one line per case plus a summary.
\set ON_ERROR_STOP on
do $$ begin perform dev004.run_all(); end $$;
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' | '
select case when r.pass then 'PASS' when c.pending is not null then 'PEND' when c.gate then 'FAIL' else 'WARN' end,
       c.grp, c.id, c.actor, 'expect '||c.expect, 'got '||r.outcome, coalesce(c.finding,'-'),
       coalesce(c.title,'')||coalesce(' [pending: '||c.pending||']','')
from dev004.cases c join dev004.results r using(id)
order by c.grp<>'matrix', (r.pass), c.grp, c.id;
select format('SUMMARY cases=%s pass=%s fail=%s warn=%s pend=%s',count(*),count(*) filter(where r.pass),
       count(*) filter(where not r.pass and c.pending is null and c.gate),
       count(*) filter(where not r.pass and c.pending is null and not c.gate),
       count(*) filter(where not r.pass and c.pending is not null))
from dev004.cases c join dev004.results r using(id);
