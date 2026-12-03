-- auth.jwt() as Supabase Auth defines it (supabase/auth migrations), for SQL suites on a bare supabase/postgres container,
-- which only ships auth.uid(), auth.role() and auth.email(). In a Supabase project Auth creates it; nothing here runs there.
-- Run as supabase_admin (the owner of the auth schema in the image).
do $$ begin
  if to_regprocedure('auth.jwt()') is null then
    execute $f$
      create function auth.jwt() returns jsonb language sql stable as $b$
        select coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                        nullif(current_setting('request.jwt.claims', true), ''))::jsonb
      $b$;
      grant execute on function auth.jwt() to public;
    $f$;
  end if;
end $$;
