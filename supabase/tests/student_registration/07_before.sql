-- Products that exist before 202611201801 (run.sh), to check which ones it starts the Köfte im Brot list with: in A
-- "Köfte im Brot", "köfte im brot XL" (other case), the menu "Köfte im Brot Menü" (a menu, never on the list), the menu
-- "Köfte Menü" and "Pommes"; in B "Köfte im Brot". Synthetic data only.
\set ON_ERROR_STOP on
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('c5000000-0000-4000-8000-000000000901','c5000000-0000-4000-8000-00000000000a','Köfte im Brot','lk-koefte-im-brot',750),
 ('c5000000-0000-4000-8000-000000000902','c5000000-0000-4000-8000-00000000000a','köfte im brot XL','lk-koefte-im-brot-xl',950),
 ('c5000000-0000-4000-8000-000000000903','c5000000-0000-4000-8000-00000000000a','Köfte im Brot Menü','lk-koefte-im-brot-menue',1150),
 ('c5000000-0000-4000-8000-000000000904','c5000000-0000-4000-8000-00000000000a','Köfte Menü','lk-koefte-menue',1150),
 ('c5000000-0000-4000-8000-000000000905','c5000000-0000-4000-8000-00000000000a','Pommes','lk-pommes',350),
 ('c5000000-0000-4000-8000-000000000911','c5000000-0000-4000-8000-00000000000b','Köfte im Brot','lk-koefte-im-brot-b',750);
insert into public.product_bundles(tenant_id, product_id) values
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000903'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000904');
