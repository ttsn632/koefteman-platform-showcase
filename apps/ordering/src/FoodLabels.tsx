import { useEffect, useState } from 'react';
import { additiveNames, allergenNames, legendFor, NOT_ORDERABLE, optionFood, productFood, type CombinedFood, type FoodDeclaration, type StorefrontFoodInfo } from './foodInfo';

// The shop's address of the allergen page.
export const ALLERGEN_HASH='#allergene';

// Compact menu codes ("A, G, 1") under an option's or a product's name: shared with the kiosk (@koefteman/shop-ui).
export { FoodCodes } from '@koefteman/shop-ui/dialog';

// The product card's only food line (owner's call 17.11.2026: no codes on the cards; the names stay in the product window
// a tap opens, the cart, the checkout and on the allergen page): said only when information is missing, because then the
// product cannot be ordered. The card shows it only for a product that is not declared (OrderingApp.tsx, foodFor).
export function FoodMissingNote(){
 return <span className="food-codes missing">{NOT_ORDERABLE}</span>;
}

// Full names in the product drawer, for the product with the options currently selected: allergens and additives as
// pills with their names (LMIV: the allergens stay visible without a click); the menu's short codes ("A", "2") behind a
// toggle, the whole legend on the allergen page.
export function FoodDetails({info,food,onShowAll}:{info:StorefrontFoodInfo;food:CombinedFood;onShowAll:()=>void}){
 const allergens=allergenNames(info,food),additives=additiveNames(info,food);
 const pills=(label:string,names:string[])=><div className="food-group"><p className="food-group-label">{label}</p><ul className="food-pills" aria-label={label}>{names.map(n=><li key={n} className="food-pill">{n}</li>)}</ul></div>;
 return <section className="option-section food-details" aria-label="Allergene und Zusatzstoffe"><h3>ALLERGENE & ZUSATZSTOFFE</h3>
  {!food.declared&&<p className="food-missing-note">Für {food.missing.join(', ')} fehlen noch Allergenangaben. Diese Auswahl ist derzeit nicht bestellbar.</p>}
  {allergens.length>0&&pills('Allergene',allergens.map(a=>a.name))}
  {additives.length>0&&pills('Zusatzstoffe',additives.map(a=>a.name))}
  {food.declared&&!allergens.length&&!additives.length&&<p>Enthält keine der 14 Hauptallergene und keine kennzeichnungspflichtigen Zusatzstoffe.</p>}
  {allergens.length+additives.length>0&&<details className="food-key"><summary>Kürzel</summary><dl>{allergens.map(a=><div key={a.code}><dt>{a.label}</dt><dd>{a.name}</dd></div>)}{additives.map(a=><div key={a.code}><dt>{a.code}</dt><dd>{a.name}</dd></div>)}</dl></details>}
  <button type="button" className="food-link" onClick={onShowAll}>Alle Allergene & Zusatzstoffe ansehen →</button>
 </section>;
}

// Legend for the codes used in the cart or the checkout summary.
export function FoodLegend({info,decls,onShowAll}:{info:StorefrontFoodInfo;decls:FoodDeclaration[];onShowAll?:()=>void}){
 const{allergens,additives}=legendFor(info,decls);
 return <div className="food-legend">{allergens.length+additives.length>0&&<p>{[...allergens.map(a=>`${a.label} ${a.name}`),...additives.map(a=>`${a.code} ${a.name}`)].join(' · ')}</p>}{onShowAll?<button type="button" className="food-link" onClick={onShowAll}>Allergene & Zusatzstoffe →</button>:<a className="food-link" href={`/${ALLERGEN_HASH}`}>Allergene & Zusatzstoffe →</a>}</div>;
}

type PageCategory={id:string;name:string};
type PageProduct={id:string;category_id:string|null;name:string};
type FreeOption={id:string;name:string;group:string};

function DeclarationCells({info,decl}:{info:StorefrontFoodInfo;decl:FoodDeclaration|null}){
 if(!decl)return <td colSpan={2} className="food-missing-note">{NOT_ORDERABLE}</td>;
 const allergens=allergenNames(info,decl),additives=additiveNames(info,decl);
 return <><td data-label="Allergene">{allergens.length?allergens.map(a=>`${a.label} ${a.name}`).join(', '):'keine'}</td><td data-label="Zusatzstoffe">{additives.length?additives.map(a=>`${a.code} ${a.name}`).join(', '):'keine'}</td></>;
}

// The dedicated allergen page: legend, every product and every free-text option with full names.
export function AllergenInfoPage({supabase,tenantId,info,error,categories,products,onBack}:{supabase:any;tenantId:string;info:StorefrontFoodInfo|null;error:string;categories:PageCategory[];products:PageProduct[];onBack:()=>void}){
 const[options,setOptions]=useState<FreeOption[]>([]);
 // Options from the catalog are products and listed with them; free-text options are listed separately.
 useEffect(()=>{let live=true;void Promise.all([supabase.from('product_option_groups').select('id,name').eq('tenant_id',tenantId).eq('is_active',true),
  supabase.from('product_option_group_items').select('id,group_id,name,linked_product_id').eq('tenant_id',tenantId).eq('is_active',true).is('linked_product_id',null).order('sort_order').order('name')])
  .then(([g,i]:any[])=>{if(!live||g.error||i.error)return;const names=new Map<string,string>((g.data??[]).map((x:{id:string;name:string})=>[x.id,x.name]));
   setOptions((i.data??[]).filter((x:{group_id:string})=>names.has(x.group_id)).map((x:{id:string;name:string;group_id:string})=>({id:x.id,name:x.name,group:names.get(x.group_id)!})))});return()=>{live=false}},[supabase,tenantId]);
 const sections=[...categories.map(c=>({id:c.id,name:c.name,items:products.filter(p=>p.category_id===c.id)})),{id:'none',name:'Weitere Gerichte',items:products.filter(p=>!p.category_id||!categories.some(c=>c.id===p.category_id))}].filter(s=>s.items.length);
 return <main className="allergen-page" id="allergene"><button type="button" className="food-link" onClick={onBack}>← Zur Speisekarte</button><p className="drawer-label">PFLICHTANGABEN NACH LMIV</p><h1>Allergene & Zusatzstoffe</h1>
  <p>Die Kürzel stehen bei jedem Gericht, wenn du es antippst. Bei Fragen zu Allergenen hilft dir das Restaurant gern persönlich weiter.</p>
  {error&&<div className="ordering-error">Allergeninformationen konnten nicht geladen werden. Bitte frag vor der Bestellung im Restaurant nach. ({error})</div>}
  {info&&<>
   <section className="allergen-legend"><h2>KÜRZEL</h2><dl>{info.allergens.map(a=><div key={a.code}><dt><span className="food-code">{a.label}</span>{a.name}</dt><dd>{a.description}</dd></div>)}{info.additives.map(a=><div key={a.code}><dt><span className="food-code">{a.code}</span>{a.name}</dt></div>)}</dl></section>
   {sections.map(s=><section className="allergen-section" key={s.id}><h2>{s.name.toUpperCase()}</h2><div className="allergen-table-wrap"><table className="allergen-table"><thead><tr><th>Gericht</th><th>Allergene</th><th>Zusatzstoffe</th></tr></thead><tbody>{s.items.map(p=><tr key={p.id}><th scope="row">{p.name}</th><DeclarationCells info={info} decl={productFood(info,p.id)}/></tr>)}</tbody></table></div></section>)}
   {options.length>0&&<section className="allergen-section"><h2>EXTRAS & SAUCEN</h2><div className="allergen-table-wrap"><table className="allergen-table"><thead><tr><th>Option</th><th>Allergene</th><th>Zusatzstoffe</th></tr></thead><tbody>{options.map(o=><tr key={o.id}><th scope="row">{o.name}<small>{o.group}</small></th><DeclarationCells info={info} decl={optionFood(info,o.id)}/></tr>)}</tbody></table></div></section>}
  </>}
 </main>;
}
