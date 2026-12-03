-- Runs after the migrations before 202611032801: businesses that exist when the hashtag migration runs, so its start
-- values can be checked (Köfteman gets the owner's list, every other business none = the default). Synthetic data only.
insert into public.tenants(id, name, slug, is_active) values
 ('a4000000-0000-4000-8000-000000000001', 'Köfteman', 'koefteman', true),
 ('a4000000-0000-4000-8000-000000000002', 'Restaurant Roma', 'roma', true);
