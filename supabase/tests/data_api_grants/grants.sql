-- One line per Data API privilege on a public relation: "<kind>|public.<name>|<role>|<privilege>".
-- Only the privileges Supabase stops granting by default on 2026-10-30 count (select, insert, update, delete on tables;
-- usage, select on sequences), and only for the three Data API roles. The remaining defaults (e.g. truncate, maintain,
-- sequence update) stay in place and are not what the Data API needs.
-- Sequences of identity columns are skipped: an insert draws from them without any privilege on the sequence.
select format('%s|public.%I|%s|%s',
         case c.relkind when 'S' then 'sequence' else 'table' end,
         c.relname, pg_get_userbyid(a.grantee), lower(a.privilege_type))
from pg_class c
cross join lateral aclexplode(c.relacl) a
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  and pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role')
  and a.privilege_type = any (case c.relkind when 'S' then array['USAGE', 'SELECT']
                                             else array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] end)
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'i')
order by 1;
