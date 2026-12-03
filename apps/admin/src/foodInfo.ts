// Client for the tenant-scoped, audited allergen and additive RPCs (migration 202610151431). The admin UI uses
// exactly these calls, so an API or AI client with a member's JWT has the same capabilities.
export type Allergen={code:string;label:string;name:string;description:string};
export type Additive={id:string;code:string;name:string;sortOrder:number;active:boolean;inUse:boolean};
export type Declaration={allergens:string[];additives:string[];declaredAt:string|null};
export type ProductFood={productId:string;name:string;isAvailable:boolean;declaration:Declaration|null};
export type OptionItemFood={itemId:string;groupId:string;groupName:string;name:string;isActive:boolean;linkedProductId:string|null;declaration:Declaration|null};
export type FoodInfo={allergens:Allergen[];additives:Additive[];products:ProductFood[];optionItems:OptionItemFood[];missing:{products:number;optionItems:number};canEdit:boolean};
// What the editor holds: declared=false means "information missing" and is saved as no declaration.
export type FoodDraft={declared:boolean;allergens:string[];additives:string[]};
export type AdditiveChange={code:string;name?:string;active?:boolean;sortOrder?:number;remove?:boolean};

export const EMPTY_DRAFT:FoodDraft={declared:false,allergens:[],additives:[]};
const strings=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'):[];
function declaration(raw:any):Declaration|null{
 if(!raw||typeof raw!=='object')return null;
 return{allergens:strings(raw.allergens),additives:strings(raw.additives),declaredAt:typeof raw.declaredAt==='string'?raw.declaredAt:null};
}

export function normalizeFoodInfo(raw:any):FoodInfo{
 const list=(v:unknown)=>Array.isArray(v)?v:[];
 return{
  allergens:list(raw?.allergens).map((a:any)=>({code:String(a.code),label:String(a.label),name:String(a.name),description:String(a.description??'')})),
  additives:list(raw?.additives).map((a:any)=>({id:String(a.id),code:String(a.code),name:String(a.name),sortOrder:Number(a.sortOrder)||0,active:a.active!==false,inUse:a.inUse===true})),
  products:list(raw?.products).map((p:any)=>({productId:String(p.productId),name:String(p.name??''),isAvailable:p.isAvailable!==false,declaration:declaration(p.declaration)})),
  optionItems:list(raw?.optionItems).map((i:any)=>({itemId:String(i.itemId),groupId:String(i.groupId),groupName:String(i.groupName??''),name:String(i.name??''),
   isActive:i.isActive!==false,linkedProductId:typeof i.linkedProductId==='string'?i.linkedProductId:null,declaration:declaration(i.declaration)})),
  missing:{products:Number(raw?.missing?.products)||0,optionItems:Number(raw?.missing?.optionItems)||0},
  canEdit:raw?.canEdit===true,
 };
}

export function draftFrom(decl:Declaration|null):FoodDraft{
 return decl?{declared:true,allergens:[...decl.allergens],additives:[...decl.additives]}:{...EMPTY_DRAFT};
}
// The RPC argument: null removes the declaration.
export function declarationPayload(draft:FoodDraft){
 return draft.declared?{allergens:[...draft.allergens],additives:[...draft.additives]}:null;
}
const same=(a:string[],b:string[])=>{const x=[...a].sort(),y=[...b].sort();return x.length===y.length&&x.every((v,i)=>v===y[i])};
export function draftChanged(decl:Declaration|null,draft:FoodDraft){
 if(!decl)return draft.declared;
 return !draft.declared||!same(decl.allergens,draft.allergens)||!same(decl.additives,draft.additives);
}
export function toggleCode(list:string[],code:string){return list.includes(code)?list.filter(c=>c!==code):[...list,code]}

// Short menu codes, e.g. "A, G · 1, 2"; "keine" for a declaration without allergens and additives.
export function codesLabel(info:Pick<FoodInfo,'allergens'|'additives'>,decl:Pick<Declaration,'allergens'|'additives'>|null){
 if(!decl)return '';
 const allergens=info.allergens.filter(a=>decl.allergens.includes(a.code)).map(a=>a.label);
 const additives=info.additives.filter(a=>decl.additives.includes(a.code)).map(a=>a.code);
 const parts=[allergens.join(', '),additives.join(', ')].filter(Boolean);
 return parts.length?parts.join(' · '):'keine';
}

// Go-live checklist: what customers cannot order yet ("Allergenangaben fehlen – derzeit nicht bestellbar"; the order
// RPC refuses it, migration 202610151432). Sold-out products and inactive option items do not block go-live but are
// listed once they come back.
export function missingProducts(info:FoodInfo){return info.products.filter(p=>p.isAvailable&&!p.declaration)}
export function missingProductIds(info:FoodInfo){return new Set(missingProducts(info).map(p=>p.productId))}
export function missingOptionItems(info:FoodInfo){return info.optionItems.filter(i=>i.isActive&&!i.declaration)}
export function goLiveReady(info:FoodInfo){return info.missing.products===0&&info.missing.optionItems===0}
export function missingSummary(info:FoodInfo){
 const parts=[info.missing.products&&`${info.missing.products} ${info.missing.products===1?'Produkt':'Produkte'}`,
  info.missing.optionItems&&`${info.missing.optionItems} ${info.missing.optionItems===1?'Option':'Optionen'}`].filter(Boolean);
 return parts.length?`${parts.join(' und ')} ohne Allergen- und Zusatzstoffangaben`:'';
}

export const BLOCKED_HINT='Diese Artikel sind im Shop nicht bestellbar, bis ihre Allergen- und Zusatzstoffangaben erfasst sind.';
// The blocking items by name, options with their group.
export function blockingNames(info:FoodInfo){
 return{products:missingProducts(info).map(p=>p.name),options:missingOptionItems(info).map(i=>`${i.name} (${i.groupName})`)};
}

async function call(db:any,fn:string,args:Record<string,unknown>){
 const{data,error}=await db.rpc(fn,args);
 if(error)throw new Error(error.message);
 return data;
}
export async function loadFoodInfo(db:any,tenantId:string){
 return normalizeFoodInfo(await call(db,'get_food_info_v1',{p_tenant_id:tenantId}));
}
export async function saveProductFood(db:any,tenantId:string,productId:string,draft:FoodDraft){
 await call(db,'set_product_food_info_v1',{p_tenant_id:tenantId,p_product_id:productId,p_declaration:declarationPayload(draft),p_source:'admin_ui'});
}
export async function saveOptionItemFood(db:any,tenantId:string,itemId:string,draft:FoodDraft){
 await call(db,'set_option_item_food_info_v1',{p_tenant_id:tenantId,p_item_id:itemId,p_declaration:declarationPayload(draft),p_source:'admin_ui'});
}
export async function saveAdditives(db:any,tenantId:string,changes:AdditiveChange[]){
 await call(db,'set_tenant_additives_v1',{p_tenant_id:tenantId,p_changes:changes,p_source:'admin_ui'});
}
