// Allergens and additives in the shop (LMIV): what a customer sees before adding to the cart. Data comes from
// get_storefront_food_info_v1 (migration 202610151431); a product or option item without a declaration has no
// information yet, which the shop says instead of showing nothing, and cannot be ordered (the order RPC refuses it too,
// migration 202610151432).
// The information itself, combining and codes are shared with the kiosk (@koefteman/orders/food); this file adds the
// shop's loading and what may be ordered.
import { combineFood, normalizeStorefrontFoodInfo, optionFood, productFood, type StorefrontFoodInfo } from '@koefteman/orders/food';
export { type FoodAllergen, type FoodAdditive, type FoodDeclaration, type StorefrontFoodInfo, type CombinedFood, normalizeStorefrontFoodInfo, productFood, optionFood, combineFood, NOT_ORDERABLE, foodCodes, allergenNames, additiveNames, foodSummary, legendFor } from '@koefteman/orders/food';
export async function loadStorefrontFoodInfo(supabase:any,tenantId:string){
 const{data,error}=await supabase.rpc('get_storefront_food_info_v1',{p_tenant_id:tenantId});
 if(error)throw new Error(error.message);
 const info=normalizeStorefrontFoodInfo(data);
 if(!info)throw new Error('Allergeninformationen sind für dieses Restaurant nicht verfügbar.');
 return info;
}

// A menu (docs/MENUES.md) needs no declaration of its own: its chosen products and their options are its parts.
export function lineFood(info:StorefrontFoodInfo,product:{id:string;name:string},options:{id:string;name:string}[],isMenu=false){
 return combineFood(info,[...(isMenu?[]:[{name:product.name,declaration:productFood(info,product.id)}]),...options.map(o=>({name:o.name,declaration:optionFood(info,o.id)}))]);
}
// A cart line: a menu line's parts are its chosen products and their options (component_options).
type FoodLine={product:{id:string;name:string};options:{id:string;name:string}[];component_options?:{id:string;name:string}[][]};
export function cartLineFood(info:StorefrontFoodInfo,line:FoodLine){
 return Array.isArray(line.component_options)?lineFood(info,line.product,[...line.options,...line.component_options.flat()],true):lineFood(info,line.product,line.options);
}

// Nothing can go into the cart or be ordered while the information is loading, failed to load or missing for a part.
export function orderable(info:StorefrontFoodInfo|null,product:{id:string;name:string},options:{id:string;name:string}[]=[],isMenu=false){
 return Boolean(info&&lineFood(info,product,options,isMenu).declared);
}
// The order RPC's refusal (SQLSTATE 22023) as the customer reads it.
export const ORDER_REFUSED_NOT_DECLARED='Für einige Positionen fehlen Allergenangaben – derzeit nicht bestellbar. Bitte Warenkorb prüfen.';
export function isMissingAllergenError(error:unknown){
 const e=error as {code?:unknown;message?:unknown}|null;
 return Boolean(e&&typeof e==='object'&&e.code==='22023'&&typeof e.message==='string'&&e.message.startsWith('allergen information missing'));
}
export function cartOrderable(info:StorefrontFoodInfo|null,lines:FoodLine[]){
 return lines.every(line=>Boolean(info&&cartLineFood(info,line).declared));
}

