# Allergens and additives

Online food orders in Germany must show the 14 main allergens (LMIV Annex II) before the purchase, and declarable additives (Zusatzstoffe) must be labelled. Each product and option item carries this information, and the shop shows it before an item goes into the cart. An item without this information cannot be ordered. Migrations: `supabase/migrations/202610151431_food_allergens_additives.sql` (data and RPCs) and `supabase/migrations/202610151432_food_info_block_undeclared_orders.sql` (order enforcement).

## Data

| Table | Content | Who writes |
|---|---|---|
| `food_allergens` | The 14 allergens (`gluten`, `crustaceans`, `eggs`, `fish`, `peanuts`, `soy`, `milk`, `nuts`, `celery`, `mustard`, `sesame`, `sulphites`, `lupin`, `molluscs`) with the menu letter (A–H, L–P, R), name and legal description. This is platform reference data, not tenant data. | migration only |
| `food_additive_defaults` | The default additive list (1 mit Farbstoff … 12 chininhaltig) that every tenant starts with. | migration only |
| `tenant_additives` | The tenant's own additive list: number (`code`, 1–999), name, order and an `is_active` flag. It is seeded from the defaults for existing tenants and, through a trigger, for every new tenant. | `set_tenant_additives_v1` |
| `food_declarations` | One row per declared product or free-text option item, holding its allergen codes. | `set_product_food_info_v1`, `set_option_item_food_info_v1` |
| `food_declaration_additives` | The additives of a declaration. | same RPCs |

**Declared vs missing.** A product or option item has information only once someone confirms it. An empty declaration is valid and means "none of the 14 allergens and no declarable additives". A missing declaration means the information is still missing:

- The shop shows "Allergenangaben fehlen – derzeit nicht bestellbar", and the item cannot be ordered.
- The admin names the item in the go-live check of Sortiment → Allergene & Zusatzstoffe and counts it in the go-live checklist of the overview.

An option item that is linked to a catalog product (`linked_product_id`) uses that product's declaration. Only free-text option items have their own.

An additive that a declaration still uses cannot be deleted; it can only be deactivated. An inactive additive is no longer offered in the editor, but it stays on the declarations that use it and in the shop legend.

## Interface (admin UI, API, AI)

The admin UI, API clients and AI agents use the same RPCs over PostgREST, with a signed-in member's token. `p_source` is `admin_ui`, `api` or `ai`, and the actor is always the token's user. Every write is audited in `tenant_admin_audit_events`:

- actions `food_info.product_declared`, `food_info.product_cleared`, `food_info.option_item_declared`, `food_info.option_item_cleared` and `food_info.additives_updated`;
- each row records the previous and next value.

| Operation | RPC | Who |
|---|---|---|
| Read everything: legend, additives, every product (except menus, which need no declaration) and option item with its declaration, the go-live counts (`missing.products`, `missing.optionItems`: available products and active option items without a declaration) and `canEdit` | `get_food_info_v1(p_tenant_id)` | any member (suspended tenants stay readable) |
| Declare a product | `set_product_food_info_v1(p_tenant_id, p_product_id, p_declaration, p_source)` with `p_declaration = {"allergens": ["gluten","milk"], "additives": ["1","2"]}`, or `null` to remove the declaration | owner, admin of an active tenant |
| Declare a free-text option item | `set_option_item_food_info_v1(p_tenant_id, p_item_id, p_declaration, p_source)` (refused for linked items) | owner, admin of an active tenant |
| Edit the additive list | `set_tenant_additives_v1(p_tenant_id, p_changes, p_source)` with `p_changes = [{"code":"13","name":"mit Nitritpökelsalz"}, {"code":"12","active":false}, {"code":"11","remove":true}]` | owner, admin of an active tenant |
| Shop | `get_storefront_food_info_v1(p_tenant_id)`: legend, additives, declarations of available products and active option items keyed by id; `null` for unknown or suspended tenants | anon |

Usta (the AI in Sortiment) declares allergens only from a list the restaurant gives it, as proposals (`product.allergens`) that an owner or admin accepts; the letters come from the list's line, never from the model, and accepting runs `set_product_food_info_v1` with source `ai` (migration `202611031501_usta_allergens.sql`, `docs/USTA_SORTIMENT.md` "Allergene aus deiner Liste"). The list's letters are translated by meaning into these codes, never stored as written: by default the owner's A–N in the order of Annex II (I Sellerie … N Weichtiere, so the list's I is stored as `celery` and shown as L), or the legend that comes with the list.

A declaration must contain both keys, `allergens` and `additives`, and each must be an array of codes. Unknown codes are refused (`22023`). Tenant members cannot write the tables directly.

## Enforcement

The information must be available before the purchase, so an undeclared item cannot be sold. An item counts as declared if:

- it has a declaration, even an empty one;
- for a linked option item, its product has one;
- for a menu (`docs/MENUES.md`), always: the menu itself needs no declaration, but each chosen product (a slot option, so its product's declaration) and each of its options needs one.

The rule is enforced in three places:

- **Server (shop).** `create_public_order_secure_v1` refuses an order whose product or any selected option item has no declaration. The error is `allergen information missing: <names>` with SQLSTATE `22023`, and no order is stored. The check runs after `create_public_order_v1` has validated and stored the items, and the whole order is rolled back. `create_public_order_v1` is not replaced, so it stays callable by the service role only.
- **Server (Theke / Telefon).** `create_counter_order_v1` runs the same check after item insert (`docs/THEKE.md`): catalog products without a declaration and options without one are refused with the same error; menus (`product_bundles`) and free lines (`product_id` null) are excluded.
- **Shop.** An undeclared product cannot be added to the cart: its add button is disabled. Undeclared options and drinks cannot be selected. While the information is loading or failed to load, nothing can be added. Cart lines restored from the device that are now undeclared are marked and block the checkout, and so does missing information in the checkout itself. If the server still refuses the order (for example because the shop's information was out of date), the checkout shows a German notice to check the cart instead of the database message.

## Admin

- **Sortiment → Allergene & Zusatzstoffe.** This tab holds the go-live check, which names every product and option that blocks and says that they cannot be ordered until declared (with a "nur fehlende" filter), and the declarations of products and free-text options, each with an inline editor. It also lets you edit the additive list and shows the 14 allergens.
- **Product editor.** Each product has an "Allergene & Zusatzstoffe" section; for a menu it only notes that the information comes from the chosen products and options, and saving leaves any declaration of the menu untouched. A declaration exists only after "Angaben vollständig und geprüft" is ticked. Saving a product without changing this section does not touch the declaration. The product table shows the codes, "Angaben fehlen", or "Aus den Bestandteilen" for a menu. While available products are undeclared, the Produkte tab also shows the go-live count of those products with a "Nur fehlende anzeigen" filter (the same missing set as the go-live check).
- **Overview.** Owners, admins and staff see the allergen step of the go-live checklist: how many products and options still lack information, with a button to the tab (which names them). Only owners and admins can edit; other roles see the information read-only.

## Shop

- **Product list.** The cards show no codes (owner's decision, 17.11.2026); a product without information still says "Allergenangaben fehlen – derzeit nicht bestellbar". A tap on a card opens the product drawer with the full information.
- **Product drawer.** It names every allergen and additive of the product together with the options currently selected, as name pills grouped under "Allergene" and "Zusatzstoffe" (the menu's short codes behind "Kürzel"), and says which part has no information. Each option and drink shows its codes.
- **Cart and checkout summary.** Each line shows its combined codes, followed by a legend of the codes used.
- **Allergen page.** The page at `#allergene` (linked below the menu, in the drawer, the cart and the checkout) lists the legend and every product by category, and every free-text option.

If the information cannot be loaded, the shop says so and nothing can be ordered. It never shows an empty field.

## Release

**After `202610151432`, no product or option is orderable until it is declared.** Existing products and free-text options have no declaration, so that migration blocks every order that contains one. Release in this order:

1. Apply `202610151431` (data and RPCs). Orders keep working.
2. Deploy the admin Worker. Declare every available product and active option item, in Sortiment → Allergene & Zusatzstoffe or through `set_product_food_info_v1` / `set_option_item_food_info_v1`, until the go-live check is empty.
3. Apply `202610151432` and deploy the ordering Worker.

The admin and ordering Workers ship in the same PR (DEV-002 runbook, step 3). If both Workers are deployed together in step 2, the shop blocks undeclared items in the browser from that moment on, before `202610151432` is applied. Without `202610151431`, the shop shows the "could not be loaded" notice and blocks ordering, and the admin shows an error banner.

The staging seed (`supabase/seed/staging_test_tenant.sql`) declares its synthetic test items as empty, so staging orders keep working.

## Tests

- `supabase/tests/food_info/run.sh` runs in networkless Postgres. It covers:
  - grants, and that direct writes are refused;
  - the defaults for existing and new tenants;
  - role, tenant and suspension checks;
  - validation, audit, linked option items and the storefront read;
  - the order path: undeclared products and options refused (`22023`, no order stored), empty declarations accepted, linked options following their product;
  - the additive list rules and cascades.
- `node --test apps/admin/tests/food-info.test.mjs apps/ordering/tests/food-info.test.mjs` covers:
  - the RPC client and the go-live helpers;
  - the editor rendering;
  - the go-live list of blocking products and options;
  - the shop's codes, drawer details, legend and allergen page, and the orderable rules for products, options and restored cart lines.
- The other SQL suites that place orders (`admin_authz`, `d3_order_pause`, `dev002_pkga`, `dev002_pkgb`, `dev002_pkgc`, `dev004`, `dev011_delivery_zones`) declare their fixture products and option items.
