// Allergens and additives (LMIV) as the shop and the kiosk show them (docs/ALLERGENS.md): the information from
// get_storefront_food_info_v1 (migration 202610151431), a product's or an option's declaration, the declarations of
// several parts combined, and their short codes ("A, G, 1") and spoken form. A product or option item without a
// declaration has no information yet. Pure; apps/ordering/src/foodInfo.ts adds the shop's loading and ordering rules.
export type FoodAllergen={code:string;label:string;name:string;description:string};
export type FoodAdditive={code:string;name:string};
export type FoodDeclaration={allergens:string[];additives:string[]};
export type StorefrontFoodInfo={allergens:FoodAllergen[];additives:FoodAdditive[];products:Record<string,FoodDeclaration>;optionItems:Record<string,FoodDeclaration>};
// A cart line or product with its options: the union of all parts; declared only if every part is.
export type CombinedFood=FoodDeclaration&{declared:boolean;missing:string[]};

const strings=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'):[];
function declarations(raw:unknown){
 const out:Record<string,FoodDeclaration>={};
 if(raw&&typeof raw==='object')for(const[id,d]of Object.entries(raw as Record<string,any>))if(d&&typeof d==='object')out[id]={allergens:strings(d.allergens),additives:strings(d.additives)};
 return out;
}
export function normalizeStorefrontFoodInfo(raw:any):StorefrontFoodInfo|null{
 if(!raw||typeof raw!=='object')return null;
 const list=(v:unknown)=>Array.isArray(v)?v:[];
 return{allergens:list(raw.allergens).map((a:any)=>({code:String(a.code),label:String(a.label),name:String(a.name),description:String(a.description??'')})),
  additives:list(raw.additives).map((a:any)=>({code:String(a.code),name:String(a.name)})),
  products:declarations(raw.products),optionItems:declarations(raw.optionItems)};
}
export function productFood(info:StorefrontFoodInfo,productId:string):FoodDeclaration|null{return info.products[productId]??null}
export function optionFood(info:StorefrontFoodInfo,itemId:string):FoodDeclaration|null{return info.optionItems[itemId]??null}

// Codes in legend order: allergens by law order, additives by the tenant's list order.
function ordered(info:StorefrontFoodInfo,allergens:Iterable<string>,additives:Iterable<string>):FoodDeclaration{
 const a=new Set(allergens),z=new Set(additives);
 return{allergens:info.allergens.filter(x=>a.has(x.code)).map(x=>x.code),additives:info.additives.filter(x=>z.has(x.code)).map(x=>x.code)};
}
export function combineFood(info:StorefrontFoodInfo,parts:{name:string;declaration:FoodDeclaration|null}[]):CombinedFood{
 const declared=parts.filter(p=>p.declaration);
 return{...ordered(info,declared.flatMap(p=>p.declaration!.allergens),declared.flatMap(p=>p.declaration!.additives)),
  declared:declared.length===parts.length,missing:parts.filter(p=>!p.declaration).map(p=>p.name)};
}
export const NOT_ORDERABLE='Allergenangaben fehlen – derzeit nicht bestellbar';
// Short menu codes: allergen letters, then additive numbers ("A, G, 1, 2").
export function foodCodes(info:StorefrontFoodInfo,decl:FoodDeclaration){
 return[...info.allergens.filter(a=>decl.allergens.includes(a.code)).map(a=>a.label),...info.additives.filter(a=>decl.additives.includes(a.code)).map(a=>a.code)];
}
export function allergenNames(info:StorefrontFoodInfo,decl:FoodDeclaration){return info.allergens.filter(a=>decl.allergens.includes(a.code))}
export function additiveNames(info:StorefrontFoodInfo,decl:FoodDeclaration){return info.additives.filter(a=>decl.additives.includes(a.code))}
// Spoken form for screen readers and tooltips.
export function foodSummary(info:StorefrontFoodInfo,decl:FoodDeclaration){
 const allergens=allergenNames(info,decl).map(a=>a.name),additives=additiveNames(info,decl).map(a=>a.name);
 if(!allergens.length&&!additives.length)return 'Enthält keine der 14 Hauptallergene und keine kennzeichnungspflichtigen Zusatzstoffe.';
 return[allergens.length&&`Allergene: ${allergens.join(', ')}.`,additives.length&&`Zusatzstoffe: ${additives.join(', ')}.`].filter(Boolean).join(' ');
}
// Legend entries for the codes that appear in the given declarations (cart and checkout summary).
export function legendFor(info:StorefrontFoodInfo,decls:FoodDeclaration[]){
 const used=ordered(info,decls.flatMap(d=>d.allergens),decls.flatMap(d=>d.additives));
 return{allergens:allergenNames(info,used),additives:additiveNames(info,used)};
}
