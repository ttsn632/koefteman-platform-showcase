import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { supabase } from './main';
import ProductOptions from './ProductOptions';
import { ProductFoodSection } from './FoodInfoFields';
import { listingToggle, soldOutToggle } from './productStatus';
import { menuError, menuIdSet } from './menuModel';
import Sheet from './ui/Sheet';
import Button from './ui/Button';
import Icon from './ui/Icon';
import Menu from './ui/Menu';
import Popover from './ui/Popover';
import { buttonClass } from './ui/Button';
import Notice from './ui/Notice';
import Switch from './ui/Switch';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import EmptyState from './ui/EmptyState';
import DataTable, { RowCheck, TableSearch } from './ui/DataTable';
import { productSuggestions } from './agentModel';
import { CATALOG_CHANGED, COST_PROPOSALS_CHECK } from './sortimentAgentModel';
import AuditTimeline from './AuditTimeline';
import { SuggestedChange, SuggestionBar, SuggestionReason, SuggestionRow } from './ui/AgentSuggestions';
import { PageActions } from './ui/PageHeader';
import { Select } from './ui/Field';
import { useCommandIntent } from './commandIntent';
import { costText, costsPayload, purchaseNetFromGross, saveCosts, shouldSaveCosts, type ProductCostRow } from './calculationModel';
import { isManager, type Role } from './roleModel';
import ProductPhotoField, { type FinishPhotoEdit } from './ProductPhoto';
import { MEDIA_COLUMNS, PRODUCT_IMAGE_COLUMNS, normalizeMedia, photoUrl, photosOnly, productImageOf, saveProductImage, type PhotoDraft, type PhotoSaveError, type ProductImageColumns, type ProductMedia } from './productImage';
import ProductVideoField from './ProductVideoField';
import { PRODUCT_VIDEO_COLUMNS, productVideoOf, saveProductVideo, videoUrl, type ProductVideoColumns, type VideoDraft, type VideoSaveError } from './productVideo';
import { EMPTY_DRAFT, codesLabel, draftChanged, draftFrom, loadFoodInfo, missingProductIds, saveProductFood, type FoodDraft, type FoodInfo } from './foodInfo';
import { comingSoonLabel, isComingSoon, localToday, longDate } from '@koefteman/orders/coming-soon';

type Category={id:string;name:string;slug:string;parent_id:string|null;is_active:boolean;sort_order:number};
type Product={id:string;name:string;slug:string;description:string|null;category_id:string|null;price_cents:number;selling_price_net_cents:number|null;selling_price_gross_cents:number|null;purchase_price_net_cents:number|null;purchase_price_gross_cents:number|null;tax_rate:number;deposit_cents?:number|null;sku:string|null;ean:string|null;unit:string;stock_quantity:number;minimum_stock:number;stock_management:boolean;allow_negative_stock:boolean;is_available:boolean;is_sold_out:boolean;coming_soon?:boolean;available_from?:string|null;image_url:string|null;image_alt:string|null;sort_order:number;archived_at?:string|null}&ProductImageColumns&ProductVideoColumns;
// Purchase price, stock, SKU and EAN are not readable on products; members load them via product_internal_fields_v1.
const MENU_REFUSED='Produkt gespeichert, „auch bei Combos und Menüs anzeigen“ aber nicht geändert: Das dürfen nur Inhaber und Admins eines aktiven Betriebs.';
const UNLINK_REFUSED='Produkt gespeichert, die abgewählten Optionsgruppen aber nicht entfernt: Das dürfen nur Inhaber und Admins eines aktiven Betriebs.';
const PRODUCT_COLUMNS='id,name,slug,description,category_id,price_cents,selling_price_net_cents,selling_price_gross_cents,tax_rate,deposit_cents,unit,stock_management,allow_negative_stock,is_available,is_sold_out,coming_soon,available_from,archived_at,image_url,image_alt,sort_order,'+PRODUCT_IMAGE_COLUMNS+','+PRODUCT_VIDEO_COLUMNS;
type ProductInternal={product_id:string;purchase_price_net_cents:number|null;purchase_price_gross_cents?:number|null;stock_quantity:number;minimum_stock:number;sku:string|null;ean:string|null};
type OptionGroup={id:string;name:string;description:string|null;min_selections:number;max_selections:number|null;is_required:boolean;is_active:boolean;sort_order:number};
type FormState={name:string;slug:string;description:string;category_id:string;price:string;deposit:string;tax_rate:string;sku:string;ean:string;unit:string;purchase_price:string;purchase_price_gross:string;food_cost:string;packaging_cost:string;stock_quantity:string;minimum_stock:string;stock_management:boolean;allow_negative_stock:boolean;is_available:boolean;is_sold_out:boolean;coming_soon:boolean;available_from:string;image_url:string};
// The table (v2): status filter, the optional columns a user can hide (column choice "Spalten"), both remembered.
// Archived products (set_products_archived_v1, migration 202611030401) are out of the shop and hidden from every
// filter but "Archiviert", where they can be restored; nothing is deleted by archiving. "Bald verfügbar" (migration
// 202611032001): coming-soon products today (shown greyed out in the shop, orderable from their day).
type StatusFilter='all'|'shop'|'soon'|'soldout'|'archived';type Column='category'|'tax'|'allergens'|'stock';
const STATUS_OPTIONS:{value:StatusFilter;label:string}[]=[{value:'all',label:'Alle'},{value:'shop',label:'Im Shop'},{value:'soon',label:'Bald verfügbar'},{value:'soldout',label:'Ausverkauft'},{value:'archived',label:'Archiviert'}];
const isArchived=(product:{archived_at?:string|null})=>!!product.archived_at;
const COLUMNS:{id:Column;label:string}[]=[{id:'category',label:'Kategorie'},{id:'tax',label:'MwSt.'},{id:'allergens',label:'Allergene'},{id:'stock',label:'Lager'}];
const UNIT_SHORT:Record<string,string>={piece:'Stk.',kg:'kg',g:'g',liter:'l',portion:'Port.'};
const TAX_OPTIONS=[{value:'7',label:'7 %'},{value:'19',label:'19 %'},{value:'other',label:'Anderer'}];
const euro=(c:number)=>`${(c/100).toFixed(2).replace('.',',')} €`;
const percent=(rate:number)=>`${String(rate).replace('.',',')} %`;
const isWebUrl=(value:string)=>/^https?:\/\/[^\s/]+\.[^\s]+$/.test(value.trim());
type CatalogState={selectedCategory:string;search:string;status:StatusFilter;hidden:Column[];form:FormState;editingId:string|null;showProduct:boolean;showOptions:boolean;optionsProductId:string|null;selectedOptionGroupIds:string[];notInMenuGroupIds:string[]};
const emptyForm:FormState={name:'',slug:'',description:'',category_id:'',price:'',deposit:'',tax_rate:'19',sku:'',ean:'',unit:'piece',purchase_price:'',purchase_price_gross:'',food_cost:'',packaging_cost:'',stock_quantity:'0',minimum_stock:'0',stock_management:false,allow_negative_stock:false,is_available:true,is_sold_out:false,coming_soon:false,available_from:'',image_url:''};
const productSnapshot=(form:FormState,groupIds:string[],notInMenuIds:string[])=>JSON.stringify([form,[...groupIds].sort(),[...notInMenuIds].sort()]);
const emptyState:CatalogState={selectedCategory:'all',search:'',status:'all',hidden:[],form:emptyForm,editingId:null,showProduct:false,showOptions:false,optionsProductId:null,selectedOptionGroupIds:[],notInMenuGroupIds:[]};
function slugify(value:string){return value.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')}
function cents(value:string){const parsed=Number(value.replace(',','.'));return Number.isFinite(parsed)?Math.round(parsed*100):0}
function readState(tenantId:string):CatalogState{try{const raw=localStorage.getItem(`koefteman-catalog-state-${tenantId}`);return raw?{...emptyState,...JSON.parse(raw),form:{...emptyForm,...JSON.parse(raw).form}}:emptyState}catch{return emptyState}}

// Food cost and packaging (net, product_cost_fields_v1 / set_product_costs_v1) are for owners and admins only.
// Under Sortiment the page actions ("+ Produkt") go into the page head (actionsSlot) and the product count into the
// tab (onCount); on its own the catalog shows its actions above the table.
export default function ProductCatalog({tenantId,role=null,actionsSlot,onCount,onOpenMedia}:{tenantId:string;role?:Role|null;actionsSlot?:HTMLElement|null;onCount?:(count:number)=>void;onOpenMedia?:()=>void}){
  const initial=useMemo(()=>readState(tenantId),[tenantId]);
  const [products,setProducts]=useState<Product[]>([]);const [categories,setCategories]=useState<Category[]>([]);const [optionGroups,setOptionGroups]=useState<OptionGroup[]>([]);
  const [selectedOptionGroupIds,setSelectedOptionGroupIds]=useState<string[]>(initial.selectedOptionGroupIds);const [loadingProductOptionGroups,setLoadingProductOptionGroups]=useState(false);const [openedProduct,setOpenedProduct]=useState('');
  // Selected groups whose "auch bei Combos und Menüs anzeigen" is unticked (product_option_group_products.show_in_menus false); a newly selected group starts ticked.
  const [notInMenuGroupIds,setNotInMenuGroupIds]=useState<string[]>(initial.notInMenuGroupIds);
  const [selectedCategory,setSelectedCategory]=useState(initial.selectedCategory);const [search,setSearch]=useState(initial.search);const [form,setForm]=useState<FormState>(initial.form);const [editingId,setEditingId]=useState<string|null>(initial.editingId);const [showProduct,setShowProduct]=useState(initial.showProduct);const [showOptions,setShowOptions]=useState(initial.showOptions);const [optionsProduct,setOptionsProduct]=useState<Product|null>(null);const [optionsProductId,setOptionsProductId]=useState<string|null>(initial.optionsProductId);const [status,setStatus]=useState<StatusFilter>(initial.status);const [hidden,setHidden]=useState<Column[]>(initial.hidden);const [loading,setLoading]=useState(true);const [saving,setSaving]=useState(false);const [error,setError]=useState('');
  // Allergens and additives (audited RPCs). foodDraft belongs to the product being edited (null: a new one).
  const [foodInfo,setFoodInfo]=useState<FoodInfo|null>(null);const [foodDraft,setFoodDraft]=useState<{productId:string|null;draft:FoodDraft}|null>(null);const [onlyMissing,setOnlyMissing]=useState(false);
  // Products linked to HelloCash (docs/HELLOCASH.md): saving one queues a push, deleting one deactivates its article there.
  const [hellocashLinked,setHellocashLinked]=useState<Set<string>>(new Set());
  // Menus (product_bundles) are edited under Sortiment → Menüs / Combos.
  const [menuIds,setMenuIds]=useState<Set<string>>(new Set());
  // costsLoadedAsManager is true only after product_cost_fields_v1 succeeded while role is owner/admin; open dialog only then so costs are part of the opened baseline.
  const [costs,setCosts]=useState<Map<string,ProductCostRow>>(new Map());const [costsLoadedAsManager,setCostsLoadedAsManager]=useState(false);const [costsLoadFailed,setCostsLoadFailed]=useState(false);const manager=isManager(role);const canOpenProduct=!manager||costsLoadedAsManager;const loadGen=useRef(0);
  const db=supabase as any;
  // The photo of the product being edited (docs/PRODUKTFOTOS.md): a draft until the product is saved; owners and admins only.
  const [photoDraft,setPhotoDraft]=useState<PhotoDraft>({kind:'keep'});const KEEP:PhotoDraft={kind:'keep'};
  // A new photo still loading or an open crop editor: its finish waits for the photo and applies the crops as shown
  // (saving uses them; closing asks first).
  const finishCrop=useRef<FinishPhotoEdit|null>(null);const [cropping,setCropping]=useState(false);
  const onPhotoEditing=(finish:FinishPhotoEdit|null)=>{finishCrop.current=finish;setCropping(!!finish)};
  const urlOf=(path:string)=>photoUrl(db,path);
  // The video of the product being edited (docs/PRODUKTVIDEOS.md): a draft until the product is saved, like the photo.
  const [videoDraft,setVideoDraft]=useState<VideoDraft>({kind:'keep'});const KEEP_VIDEO:VideoDraft={kind:'keep'};
  const videoUrlOf=(path:string)=>videoUrl(db,path);
  async function loadLibrary():Promise<ProductMedia[]>{const result=await db.from('product_media').select(MEDIA_COLUMNS).eq('tenant_id',tenantId).order('created_at',{ascending:false});if(result.error)throw new Error(result.error.message);return (result.data??[]).map(normalizeMedia).filter(Boolean) as ProductMedia[]}
  const loadMedia=async()=>photosOnly(await loadLibrary());
  async function loadCosts():Promise<{ok:true;rows:ProductCostRow[]}|{ok:false;message:string}>{if(!manager)return{ok:true,rows:[]};const result=await db.rpc('product_cost_fields_v1',{p_tenant_id:tenantId});if(result.error)return{ok:false,message:result.error.message};return{ok:true,rows:(result.data??[]) as ProductCostRow[]}}
  async function loadLinks(){const links=await db.from('product_external_mappings').select('product_id').eq('tenant_id',tenantId).eq('provider','hellocash');if(!links.error)setHellocashLinked(new Set((links.data??[]).map((l:{product_id:string})=>l.product_id)))}
  // The push is queued by the database with the save; this only asks the Worker to send it now instead of at the next scheduled run.
  async function pushToHelloCash(){try{const token=(await db.auth.getSession()).data.session?.access_token;if(token)await fetch('/api/hellocash/sync',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({tenantId,source:'admin_ui'})})}catch{}}
  async function load(){const gen=++loadGen.current;setLoading(true);setError('');void loadLinks();void loadFoodInfo(db,tenantId).then(setFoodInfo,(e:Error)=>setError(`Allergenangaben: ${e.message}`));const [p,c,g,i,b,costResult]=await Promise.all([db.from('products').select(PRODUCT_COLUMNS).eq('tenant_id',tenantId).order('sort_order').order('name'),db.from('categories').select('*').eq('tenant_id',tenantId).order('sort_order').order('name'),db.from('product_option_groups').select('*').eq('tenant_id',tenantId).eq('kind','options').eq('is_active',true).order('sort_order').order('name'),db.rpc('product_internal_fields_v1',{p_tenant_id:tenantId}),db.from('product_bundles').select('product_id').eq('tenant_id',tenantId),manager?loadCosts():Promise.resolve({ok:true as const,rows:[] as ProductCostRow[]})]);if(gen!==loadGen.current)return;if(p.error)setError(p.error.message);if(c.error)setError(c.error.message);if(g.error)setError(g.error.message);if(i.error)setError(i.error.message);if(b.error)setError(b.error.message);if(manager&&!costResult.ok)setError(`Kosten: ${costResult.message}`);setMenuIds(menuIdSet(b.data??[]));const internal=new Map<string,ProductInternal>((i.data??[]).map((row:ProductInternal)=>[row.product_id,row]));const nextProducts:Product[]=(p.data??[]).map((product:Product)=>{const row=internal.get(product.id);return{...product,purchase_price_net_cents:row?.purchase_price_net_cents??null,purchase_price_gross_cents:row?.purchase_price_gross_cents??null,stock_quantity:Number(row?.stock_quantity??0),minimum_stock:Number(row?.minimum_stock??0),sku:row?.sku??null,ean:row?.ean??null}});setProducts(nextProducts);setCategories(c.data??[]);setOptionGroups(g.data??[]);if(optionsProductId)setOptionsProduct(nextProducts.find((x:Product)=>x.id===optionsProductId)??null);if(manager){if(costResult.ok){setCosts(new Map(costResult.rows.map(row=>[row.product_id,row])));setCostsLoadedAsManager(true);setCostsLoadFailed(false)}else{setCosts(new Map());setCostsLoadedAsManager(false);setCostsLoadFailed(true)}}else{setCosts(new Map());setCostsLoadedAsManager(false);setCostsLoadFailed(false)}setLoading(false)}
  useEffect(()=>{void load()},[tenantId,manager]);
  // A proposal of Usta accepted in the agent panel (sortimentAgentModel.ts) changed the catalog: show it.
  useEffect(()=>{const reload=()=>void load();window.addEventListener(CATALOG_CHANGED,reload);return()=>window.removeEventListener(CATALOG_CHANGED,reload)},[tenantId,manager]);
  useEffect(()=>{if(optionsProductId&&products.length)setOptionsProduct(products.find(x=>x.id===optionsProductId)??null)},[products,optionsProductId]);
  useEffect(()=>{const state:CatalogState={selectedCategory,search,status,hidden,form,editingId,showProduct,showOptions,optionsProductId,selectedOptionGroupIds,notInMenuGroupIds};try{localStorage.setItem(`koefteman-catalog-state-${tenantId}`,JSON.stringify(state))}catch{}},[tenantId,selectedCategory,search,status,hidden,form,editingId,showProduct,showOptions,optionsProductId,selectedOptionGroupIds,notInMenuGroupIds]);
  const declarations=useMemo(()=>new Map((foodInfo?.products??[]).map(p=>[p.productId,p.declaration])),[foodInfo]);
  const declarationOf=(productId:string|null)=>productId?declarations.get(productId)??null:null;
  useEffect(()=>{if(showProduct&&foodInfo&&(!foodDraft||foodDraft.productId!==editingId))setFoodDraft({productId:editingId,draft:draftFrom(declarationOf(editingId))})},[showProduct,foodInfo,editingId]);
  const missingIds=useMemo(()=>foodInfo?missingProductIds(foodInfo):new Set<string>(),[foodInfo]);
  const visibleProducts=useMemo(()=>products.filter(product=>{if(onlyMissing&&missingIds.size>0&&!missingIds.has(product.id))return false;if((status==='archived')!==isArchived(product))return false;if(status==='shop'&&!product.is_available||status==='soldout'&&!product.is_sold_out||status==='soon'&&!isComingSoon(product))return false;const matchesCategory=selectedCategory==='all'||product.category_id===selectedCategory;const term=search.trim().toLowerCase();return matchesCategory&&(!term||product.name.toLowerCase().includes(term)||product.sku?.toLowerCase().includes(term)||product.ean?.toLowerCase().includes(term))}),[products,selectedCategory,search,status,onlyMissing,missingIds]);
  function closeProduct(){setShowProduct(false);setEditingId(null);setFoodDraft(null);setPhotoDraft(KEEP);setVideoDraft(KEEP_VIDEO)}
  // Managers must not keep a dialog open without a successful cost load (late role, failed reload).
  useEffect(()=>{if(manager&&!costsLoadedAsManager&&showProduct)closeProduct()},[manager,costsLoadedAsManager,showProduct]);
  const productDirty=showProduct&&(productSnapshot(form,selectedOptionGroupIds,notInMenuGroupIds)!==openedProduct||photoDraft.kind!=='keep'||cropping||videoDraft.kind!=='keep'||!!foodDraft&&foodDraft.productId===editingId&&draftChanged(declarationOf(editingId),foodDraft.draft));
  function closeOptions(){setShowOptions(false);setOptionsProduct(null);setOptionsProductId(null)}
  function openNewProduct(){if(!canOpenProduct)return;setPhotoDraft(KEEP);setVideoDraft(KEEP_VIDEO);setFoodDraft({productId:null,draft:{...EMPTY_DRAFT}});setEditingId(null);setSelectedOptionGroupIds([]);setNotInMenuGroupIds([]);setLoadingProductOptionGroups(false);setForm(emptyForm);setOpenedProduct(productSnapshot(emptyForm,[],[]));setShowProduct(true)}
  // ⌘K "Neues Produkt anlegen": the editor opens once the list (and, for managers, the costs) has loaded.
  useCommandIntent('newProduct',openNewProduct,{ready:canOpenProduct&&!loading&&!showProduct&&!showOptions});
  async function openEditProduct(product:Product){if(!canOpenProduct)return;setPhotoDraft(KEEP);setVideoDraft(KEEP_VIDEO);setFoodDraft(foodInfo?{productId:product.id,draft:draftFrom(declarationOf(product.id))}:null);setEditingId(product.id);setSelectedOptionGroupIds([]);setNotInMenuGroupIds([]);setLoadingProductOptionGroups(true);const row=manager?costs.get(product.id):undefined;const opened:FormState={name:product.name,slug:product.slug,description:product.description??'',category_id:product.category_id??'',price:((product.selling_price_gross_cents??product.price_cents)/100).toFixed(2),deposit:product.deposit_cents?(product.deposit_cents/100).toFixed(2):'',tax_rate:String(product.tax_rate),sku:product.sku??'',ean:product.ean??'',unit:product.unit,purchase_price:product.purchase_price_net_cents==null?'':(product.purchase_price_net_cents/100).toFixed(2),purchase_price_gross:product.purchase_price_gross_cents==null?'':(product.purchase_price_gross_cents/100).toFixed(2),food_cost:costText(row?.food_cost_net_cents??null),packaging_cost:costText(row?.packaging_cost_net_cents??null),stock_quantity:String(product.stock_quantity),minimum_stock:String(product.minimum_stock),stock_management:product.stock_management,allow_negative_stock:product.allow_negative_stock,is_available:product.is_available,is_sold_out:product.is_sold_out,coming_soon:!!product.coming_soon,available_from:product.available_from??'',image_url:product.image_url??''};setForm(opened);setOpenedProduct(productSnapshot(opened,[],[]));setShowProduct(true);const links=await db.from('product_option_group_products').select('group_id, show_in_menus').eq('tenant_id',tenantId).eq('product_id',product.id);if(links.error)setError(links.error.message);else{const groupIds=(links.data??[]).map((link:{group_id:string})=>link.group_id);const notInMenuIds=(links.data??[]).filter((link:{show_in_menus:boolean})=>!link.show_in_menus).map((link:{group_id:string})=>link.group_id);setSelectedOptionGroupIds(groupIds);setNotInMenuGroupIds(notInMenuIds);setOpenedProduct(productSnapshot(opened,groupIds,notInMenuIds))}setLoadingProductOptionGroups(false)}
  function toggleOptionGroup(groupId:string){setSelectedOptionGroupIds(ids=>ids.includes(groupId)?ids.filter(id=>id!==groupId):[...ids,groupId]);setNotInMenuGroupIds(ids=>ids.filter(id=>id!==groupId))}
  function toggleOptionGroupInMenus(groupId:string){setNotInMenuGroupIds(ids=>ids.includes(groupId)?ids.filter(id=>id!==groupId):[...ids,groupId])}
  // RLS lets only owners and admins of an active business remove or change a link and touches nothing for anyone else, without an error: a short delete or update is a refusal.
  async function saveProductOptionGroups(productId:string){const links=await db.from('product_option_group_products').select('group_id, show_in_menus').eq('tenant_id',tenantId).eq('product_id',productId);if(links.error)return links.error.message;const activeGroupIds=new Set<string>(optionGroups.map(group=>group.id));const selectedIds=new Set<string>(selectedOptionGroupIds);const existingIds=new Set<string>((links.data??[]).map((link:{group_id:string})=>link.group_id));let refused='';const idsToRemove=[...existingIds].filter(groupId=>activeGroupIds.has(groupId)&&!selectedIds.has(groupId));const groupsToAdd=optionGroups.filter(group=>selectedIds.has(group.id)&&!existingIds.has(group.id));if(idsToRemove.length){const removal=await db.from('product_option_group_products').delete().eq('tenant_id',tenantId).eq('product_id',productId).in('group_id',idsToRemove).select('group_id');if(removal.error)return removal.error.message;if((removal.data??[]).length<idsToRemove.length)refused=UNLINK_REFUSED}if(groupsToAdd.length){const addition=await db.from('product_option_group_products').insert(groupsToAdd.map(group=>({tenant_id:tenantId,product_id:productId,group_id:group.id,sort_order:group.sort_order,show_in_menus:!notInMenuGroupIds.includes(group.id)})));if(addition.error)return [refused,addition.error.message].filter(Boolean).join(' ')}const kept=(links.data??[]).filter((link:{group_id:string;show_in_menus:boolean})=>activeGroupIds.has(link.group_id)&&selectedIds.has(link.group_id)&&link.show_in_menus===notInMenuGroupIds.includes(link.group_id));for(const show of [true,false]){const ids=kept.filter((link:{group_id:string})=>notInMenuGroupIds.includes(link.group_id)!==show).map((link:{group_id:string})=>link.group_id);if(ids.length){const change=await db.from('product_option_group_products').update({show_in_menus:show}).eq('tenant_id',tenantId).eq('product_id',productId).in('group_id',ids).select('group_id');if(change.error)return [refused,change.error.message].filter(Boolean).join(' ');if((change.data??[]).length<ids.length&&!refused.includes(MENU_REFUSED))refused=[refused,MENU_REFUSED].filter(Boolean).join(' ')}}return refused}
  async function saveProduct(event:FormEvent){event.preventDefault();if(!form.name.trim())return;const checkedCosts=manager&&costsLoadedAsManager?costsPayload(form.food_cost,form.packaging_cost):null;if(checkedCosts&&!checkedCosts.ok){setError(checkedCosts.error);return}const taxText=form.tax_rate.trim().replace(',','.');const tax=Number(taxText);if(!taxText||!Number.isFinite(tax)||tax<0||tax>100){setError('Bitte einen MwSt.-Satz zwischen 0 und 100 % eingeben.');return}const deposit=form.deposit.trim()?cents(form.deposit):0;if(deposit<0||deposit>10000){setError('Bitte ein Pfand zwischen 0 und 100 € eingeben.');return}setSaving(true);setError('');const gross=cents(form.price);const net=Math.round(gross/(1+tax/100));const payload={tenant_id:tenantId,name:form.name.trim(),slug:form.slug.trim()||slugify(form.name),description:form.description.trim()||null,category_id:form.category_id||null,price_cents:gross,selling_price_gross_cents:gross,selling_price_net_cents:net,tax_rate:tax,deposit_cents:deposit,sku:form.sku.trim()||null,ean:form.ean.trim()||null,unit:form.unit,purchase_price_net_cents:form.purchase_price?cents(form.purchase_price):null,purchase_price_gross_cents:form.purchase_price&&form.purchase_price_gross?cents(form.purchase_price_gross):null,stock_quantity:Number(form.stock_quantity)||0,minimum_stock:Number(form.minimum_stock)||0,stock_management:form.stock_management,allow_negative_stock:form.allow_negative_stock,is_available:form.is_available,is_sold_out:form.is_sold_out,coming_soon:form.coming_soon,available_from:form.coming_soon&&form.available_from?form.available_from:null,image_url:form.image_url.trim()||null,image_alt:form.name.trim()};const result=editingId?await db.from('products').update(payload).eq('id',editingId).eq('tenant_id',tenantId).select('id').single():await db.from('products').insert(payload).select('id').single();if(result.error)setError(menuError(result.error));else{const productId=result.data.id;const groupProblem=await saveProductOptionGroups(productId);const foodProblem=await saveFood(productId);const costProblem=checkedCosts?.ok&&shouldSaveCosts(costsLoadedAsManager,costs.get(productId),checkedCosts.payload)?await saveCosts(db,tenantId,productId,checkedCosts.payload):null;const photoProblem=await savePhoto(productId);const videoProblem=await saveVideo(productId);if(!foodProblem&&hellocashLinked.has(productId))void pushToHelloCash();const problem=[groupProblem,foodProblem,costProblem&&`Produkt gespeichert, Kosten aber nicht: ${costProblem}`,photoProblem,videoProblem].filter(Boolean).join(' ');if(!problem)closeProduct();else if(!editingId){setEditingId(productId);setFoodDraft(d=>d&&{...d,productId})}await load();if(manager)try{window.dispatchEvent(new window.Event(COST_PROPOSALS_CHECK))}catch{/* no window */}if(problem)setError(e=>[e,problem].filter(Boolean).join(' '))}setSaving(false)}
  // A new photo stays in the Mediathek even when setting it on the product fails; the draft then holds that library
  // entry so another try does not add the photo again.
  async function savePhoto(productId:string){if(!manager)return '';const draft=finishCrop.current?await finishCrop.current():photoDraft;if(!draft)return 'Produkt gespeichert, Foto aber nicht: Das Foto konnte nicht übernommen werden.';if(draft.kind==='keep')return '';try{await saveProductImage(db,tenantId,productId,draft);setPhotoDraft(KEEP);return ''}catch(e){const added=(e as PhotoSaveError|undefined)?.addedMedia;if(added&&draft.kind==='set')setPhotoDraft({...draft,media:added});return `Produkt gespeichert, Foto aber nicht: ${e instanceof Error?e.message:String(e)}`}}
  // Like the photo: a new video stays in the Mediathek even when setting it fails; the draft then holds that library entry.
  async function saveVideo(productId:string){if(!manager||videoDraft.kind==='keep')return '';try{await saveProductVideo(db,tenantId,productId,videoDraft);setVideoDraft(KEEP_VIDEO);return ''}catch(e){const added=(e as VideoSaveError|undefined)?.addedMedia;if(added&&videoDraft.kind==='set')setVideoDraft({kind:'set',media:added});return `Produkt gespeichert, Video aber nicht: ${e instanceof Error?e.message:String(e)}`}}
  async function saveFood(productId:string){if(menuIds.has(productId)||!foodInfo?.canEdit||!foodDraft||foodDraft.productId!==editingId||!draftChanged(declarationOf(editingId),foodDraft.draft))return '';try{await saveProductFood(db,tenantId,productId,foodDraft.draft);return ''}catch(e){return `Produkt gespeichert, Allergenangaben nicht: ${e instanceof Error?e.message:String(e)}`}}
  async function removeProduct(product:Product){if(!window.confirm(`„${product.name}“ wirklich löschen?${hellocashLinked.has(product.id)?' Der verknüpfte HelloCash-Artikel wird dort auf inaktiv gesetzt (nicht gelöscht). Soll er an der Kasse aktiv bleiben, zuerst unter Integrationen → HelloCash die Verknüpfung lösen.':''}`))return;const result=await db.from('products').delete().eq('id',product.id).eq('tenant_id',tenantId);if(result.error)setError(result.error.code==='23503'?`„${product.name}“ ist die Prämie einer Stempelkarte und kann nicht gelöscht werden. Bitte zuerst unter Marketing → Treueprogramm eine andere Prämie wählen.`:result.error.message);else{if(hellocashLinked.has(product.id))void pushToHelloCash();await load()}}
  // "Archivieren" / "Wiederherstellen" (owners and admins): set_products_archived_v1 under the person's login, audited;
  // archived products leave the shop and this list (filter "Archiviert"), restored ones come back "nicht im Shop".
  async function setArchived(list:Product[],archived:boolean){const ids=list.filter(product=>isArchived(product)!==archived).map(product=>product.id);if(!ids.length){setSelected(new Set());return}
    if(archived&&!window.confirm(`${ids.length===1?`„${list.find(p=>p.id===ids[0])?.name}“`:`${ids.length} Produkte`} archivieren? Sie verschwinden aus dem Shop und aus der Produktliste (Filter „Archiviert“); nichts wird gelöscht, du kannst sie jederzeit wiederherstellen.`))return;
    setBulkSaving(true);setError('');const result=await db.rpc('set_products_archived_v1',{p_tenant_id:tenantId,p_product_ids:ids,p_archived:archived,p_source:'admin_ui'});
    if(result.error)setError(result.error.code==='42501'?'Archivieren und Wiederherstellen dürfen nur Inhaber und Admins.':result.error.message);else{setSelected(new Set());await load()}setBulkSaving(false)}
  async function toggleStatus(product:Product,update:Partial<Pick<Product,'is_available'|'is_sold_out'>>){const result=await db.from('products').update(update).eq('id',product.id).eq('tenant_id',tenantId);if(result.error)setError(menuError(result.error));else await load()}
  function openOptions(product:Product){setOptionsProduct(product);setOptionsProductId(product.id);setShowOptions(true)}
  // Rows chosen with the checkbox column; the bulk bar acts on the chosen rows that the filters show.
  const [selected,setSelected]=useState<Set<string>>(new Set());const [bulkSaving,setBulkSaving]=useState(false);
  useEffect(()=>{setSelected(current=>{const ids=new Set(products.map(p=>p.id));const kept=new Set([...current].filter(id=>ids.has(id)));return kept.size===current.size?current:kept})},[products]);
  const listed=useMemo(()=>products.filter(product=>!isArchived(product)),[products]);const archivedCount=products.length-listed.length;
  useEffect(()=>{if(!loading)onCount?.(listed.length)},[loading,listed.length,onCount]);
  const chosen=visibleProducts.filter(product=>selected.has(product.id));
  function choose(id:string,on:boolean){setSelected(current=>{const next=new Set(current);if(on)next.add(id);else next.delete(id);return next})}
  async function setListing(list:Product[],is_available:boolean){const ids=list.filter(product=>product.is_available!==is_available).map(product=>product.id);if(!ids.length){setSelected(new Set());return}setBulkSaving(true);setError('');const result=await db.from('products').update({is_available}).eq('tenant_id',tenantId).in('id',ids);if(result.error)setError(menuError(result.error));else{setSelected(new Set());await load()}setBulkSaving(false)}
  const show=(column:Column)=>!hidden.includes(column);
  function toggleColumn(column:Column){setHidden(current=>current.includes(column)?current.filter(c=>c!==column):[...current,column])}
  const categoryOf=(id:string|null)=>categories.find(category=>category.id===id)?.name??'Ohne Kategorie';
  const editing=editingId?products.find(product=>product.id===editingId):undefined;
  const editingMenu=!!editingId&&menuIds.has(editingId);
  const filtered=search.trim()!==''||selectedCategory!=='all'||status!=='all'||onlyMissing;
  function resetFilters(){setSearch('');setSelectedCategory('all');setStatus('all');setOnlyMissing(false)}
  const openLabel=canOpenProduct?'Bearbeiten':'Kosten werden geladen';
  // "Bald verfügbar": the note in the list ("Ab 01.12." / "Bald verfügbar") and the date field's hint, in the restaurant's
  // calendar (Europe/Berlin); the day itself becomes orderable without anyone switching.
  const today=localToday();const soonLabel=(product:Product)=>comingSoonLabel(product,today);
  const soonMin=(()=>{const d=new Date(`${today}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)})();
  const soonHint=!form.available_from?'Ohne Datum: ausgegraut, bis du „Bald verfügbar“ ausschaltest.':form.available_from<=today?'Das Datum ist erreicht: das Produkt ist schon normal bestellbar.':`Ab ${longDate(form.available_from)} automatisch normal bestellbar.${form.is_available?'':' Erst mit „Einzeln im Shop“ ist es im Shop zu sehen.'}`;
  const taxChoice=form.tax_rate==='7'||form.tax_rate==='19'?form.tax_rate:'other';
  const taxValue=Number(form.tax_rate.replace(',','.'))||0;
  // The purchase price may be typed gross (as the supplier bills it): the net one follows it and the VAT rate; both are
  // stored (the gross as typed, Usta's price check reads it, migration 202611032401). Typed net: the gross is cleared.
  const withTax=(tax_rate:string):FormState=>({...form,tax_rate,...(form.purchase_price_gross?{purchase_price:purchaseNetFromGross(form.purchase_price_gross,Number(tax_rate.replace(',','.'))||0)}:{})});
  const grossCents=cents(form.price);
  const newProductButton=(label:string)=><Button icon={canOpenProduct?'plus':undefined} disabled={!canOpenProduct} onClick={openNewProduct}>{canOpenProduct?label:'Kosten werden geladen'}</Button>;
  // Suggestions of the agent right in the table (UX v2): none until the agent is active (agentModel.ts).
  const suggestions=productSuggestions();const suggestionFor=new Map(suggestions.map(s=>[s.targetId,s]));
  return <div className="catalog">
    <PageActions slot={actionsSlot}>
      <Popover className="hide-phone" buttonClassName={buttonClass({variant:'secondary'})} label={<><Icon name="download" size={16}/>Import</>} panelLabel="Import" panelClassName="popover-note">
        {()=><><strong>Import · Noch nicht aktiv</strong><p>Der Katalog-Import ist noch nicht angebunden. Bis dahin legst du Produkte einzeln an.</p></>}
      </Popover>
      {costsLoadFailed&&<Button variant="secondary" onClick={()=>void load()}>Erneut laden</Button>}
      {newProductButton('Produkt')}
    </PageActions>
    {error&&!showProduct&&<Notice tone="danger">{error}</Notice>}
    {missingIds.size>0&&<Notice tone="warn" className="catalog-golive" title={`Go-live-Check: ${missingIds.size} ${missingIds.size===1?'verfügbares Produkt':'verfügbare Produkte'} ohne Allergen- und Zusatzstoffangaben.`}
      action={<label className="check"><input type="checkbox" checked={onlyMissing} onChange={e=>setOnlyMissing(e.target.checked)}/> Nur fehlende anzeigen</label>}>
      Diese Produkte sind im Shop nicht bestellbar, bis ihre Angaben im Produkt oder unter „Allergene & Zusatzstoffe“ erfasst sind.</Notice>}
    <DataTable className="catalog-table"
      toolbar={<>
        <TableSearch value={search} onChange={setSearch} placeholder="Name, SKU oder EAN"/>
        <Select aria-label="Kategorie" value={selectedCategory} onChange={e=>setSelectedCategory(e.target.value)}><option value="all">Alle Kategorien</option>{categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}</Select>
        <Segmented className="hide-phone" label="Status" options={STATUS_OPTIONS} value={status} onChange={setStatus}/>
        <span className="tbl-tools-end hide-phone"><Menu label="Spalten" icon="columns" showLabel items={COLUMNS.map(column=>({label:column.label,checked:show(column.id),onSelect:()=>toggleColumn(column.id)}))}/></span>
      </>}
      banner={<><SuggestionBar count={suggestions.length}/>{chosen.length>0&&<div className="tbl-bulk" role="region" aria-label="Auswahl">
        <strong>{chosen.length} ausgewählt</strong>
        {status==='archived'?manager&&<Button size="sm" variant="secondary" disabled={bulkSaving} title="Zurück in die Produktliste, nicht im Shop" onClick={()=>void setArchived(chosen,false)}>Wiederherstellen</Button>:<>
        <Button size="sm" variant="secondary" disabled={bulkSaving} title="Einzeln im Shop listen" onClick={()=>void setListing(chosen,true)}>In den Shop</Button>
        <Button size="sm" variant="secondary" disabled={bulkSaving} title="Nicht mehr einzeln im Shop; als Option weiter bestellbar, Menüs sind dann nicht im Shop" onClick={()=>void setListing(chosen,false)}>Aus dem Shop</Button>
        {manager&&<Button size="sm" variant="secondary" disabled={bulkSaving} title="Aus dem Shop und aus der Produktliste; nichts wird gelöscht" onClick={()=>void setArchived(chosen,true)}>Archivieren</Button>}</>}
        <Button size="sm" variant="ghost" onClick={()=>setSelected(new Set())}>Auswahl aufheben</Button>
      </div>}</>}
      foot={!loading&&products.length>0&&<>
        <span>{visibleProducts.length} von {status==='archived'?archivedCount:listed.length} Produkten{status!=='archived'&&archivedCount>0?` · ${archivedCount} archiviert`:''}</span>
        {foodInfo&&(missingIds.size===0?<span><Icon name="ok" size={14}/>Allergenangaben vollständig</span>:<span><Icon name="warn" size={14}/>{missingIds.size} ohne Allergenangaben</span>)}
      </>}>
      {loading?<EmptyState compact title="Lade Katalog …"/>
        :status==='archived'&&archivedCount===0?<EmptyState icon="products" title="Keine archivierten Produkte." action={<Button variant="secondary" onClick={resetFilters}>Alle Produkte zeigen</Button>}>Archivierte Produkte sind aus dem Shop und aus der Liste, aber nicht gelöscht. Du findest sie hier und kannst sie wiederherstellen.</EmptyState>
        :listed.length===0&&status!=='archived'?<EmptyState icon="products" title="Noch keine Produkte." action={newProductButton('Produkt anlegen')}>Lege dein erstes Produkt an oder importiere später den Katalog.</EmptyState>
        :visibleProducts.length===0?<EmptyState icon="search" title="Keine Treffer." action={filtered&&<Button variant="secondary" onClick={resetFilters}>Filter zurücksetzen</Button>}>Kein Produkt passt zu Suche und Filtern.</EmptyState>
        :<table className="tbl tbl-stack product-tbl">
          <thead><tr>
            <th className="w0"><RowCheck label="Alle wählen" checked={chosen.length===visibleProducts.length} some={chosen.length>0} onChange={on=>setSelected(on?new Set(visibleProducts.map(product=>product.id)):new Set())}/></th>
            <th>Produkt</th>{show('category')&&<th>Kategorie</th>}<th className="num">Preis</th>{show('tax')&&<th className="num">MwSt.</th>}
            {show('allergens')&&<th>Allergene</th>}{show('stock')&&<th className="num">Lager</th>}<th>Im Shop</th><th className="w0"><span className="sr-only">Aktionen</span></th>
          </tr></thead>
          <tbody>{visibleProducts.map(product=>{
            const isMenu=menuIds.has(product.id);const listing=listingToggle(product,isMenu);const soldOut=soldOutToggle(product);const declaration=declarations.get(product.id);
            const orderable=!isArchived(product)&&product.is_available&&!product.is_sold_out&&!isComingSoon(product);
            const low=product.stock_management&&product.stock_quantity<product.minimum_stock;const suggestion=suggestionFor.get(product.id);
            const cells=<>
              <td className="w0 hide-m"><RowCheck label={`${product.name} wählen`} checked={selected.has(product.id)} onChange={on=>choose(product.id,on)}/></td>
              <td><div className="cell-product"><span className="thumb">{product.image_square_path?<img src={urlOf(product.image_square_path)} alt="" loading="lazy"/>:product.image_url?<img src={product.image_url} alt=""/>:<Icon name="products" size={16}/>}</span>
                <div className="cell-product-text"><span className="cell-product-name"><span className="strong">{product.name}</span>{isMenu&&<span title="Bearbeiten unter Sortiment → Menüs / Combos"><StatusBadge tone="neutral">Menü</StatusBadge></span>}{isArchived(product)?<StatusBadge tone="neutral">Archiviert</StatusBadge>:product.is_sold_out&&<StatusBadge tone="warn">Ausverkauft</StatusBadge>}{!isArchived(product)&&soonLabel(product)&&<span title={product.is_available?'Im Shop ausgegraut, noch nicht bestellbar':'Nicht im Shop gelistet: erst „Einzeln im Shop“ zeigt es ausgegraut'}><StatusBadge tone="agent">{soonLabel(product)}</StatusBadge></span>}</span>
                  <span className="sub">{[product.sku||'Keine SKU',product.ean&&`EAN ${product.ean}`,hellocashLinked.has(product.id)&&'HelloCash'].filter(Boolean).join(' · ')}{suggestion&&<> · <SuggestionReason>{suggestion.why}</SuggestionReason></>}</span></div></div></td>
              {show('category')&&<td className="m-inline">{categoryOf(product.category_id)}</td>}
              <td className="num m-right strong">{suggestion?.field==='price'?<SuggestedChange from={suggestion.from} to={suggestion.to}/>:euro(product.selling_price_gross_cents??product.price_cents)}{product.deposit_cents?<small className="sub deposit-note">zzgl. {euro(product.deposit_cents)} Pfand</small>:null}</td>
              {show('tax')&&<td className="num m-inline">{suggestion?.field==='tax'?<SuggestedChange from={suggestion.from} to={suggestion.to}/>:percent(product.tax_rate)}</td>}
              {show('allergens')&&<td className="m-inline">{!foodInfo?<span className="muted">…</span>:isMenu?<span className="muted">Aus den Bestandteilen</span>:declaration?<span className="food-codes">{codesLabel(foodInfo,declaration)}</span>:<span className="badge food-missing">Angaben fehlen</span>}</td>}
              {show('stock')&&<td className="num m-inline">{product.stock_management?<span className={low?'stock-low':undefined} title={low?`Unter dem Mindestbestand (${product.minimum_stock})`:undefined}>{product.stock_quantity} {UNIT_SHORT[product.unit]??product.unit}</span>:<span className="muted" title="Lagerbestand nicht geführt">—</span>}</td>}
              <td className="hide-m"><Switch className="switch-bare" label={<span className="sr-only">{product.name} im Shop</span>} title={isArchived(product)?'Archiviert: zuerst wiederherstellen':listing.title} checked={listing.on} disabled={listing.disabled||isArchived(product)} onChange={()=>void toggleStatus(product,listing.update)}/></td></>;
            if(suggestion)return <SuggestionRow key={product.id} suggestion={suggestion}>{cells}</SuggestionRow>;
            return <tr key={product.id} className={[selected.has(product.id)&&'selected',!orderable&&'product-inactive'].filter(Boolean).join(' ')||undefined}>{cells}
              <td className="w0"><div className="acts">
                <button type="button" className="icon-btn" aria-label={openLabel} title={openLabel} disabled={!canOpenProduct} onClick={()=>void openEditProduct(product)}><Icon name="edit" size={16}/></button>
                <Menu label={`Mehr: ${product.name}`} items={isArchived(product)?[
                  {label:'Wiederherstellen',title:'Zurück in die Produktliste, nicht im Shop',disabled:!manager,onSelect:()=>void setArchived([product],false)},
                  'separator',
                  {label:'Löschen',danger:true,onSelect:()=>void removeProduct(product)},
                ]:[
                  {label:'Extras & Optionen',onSelect:()=>openOptions(product)},
                  {label:listing.on?(isMenu?'Aus dem Shop nehmen':'Nur noch als Option anbieten'):(isMenu?'Im Shop listen':'Einzeln im Shop listen'),title:listing.title,disabled:listing.disabled,onSelect:()=>void toggleStatus(product,listing.update)},
                  {label:product.is_sold_out?'Wieder lieferbar':'Als ausverkauft markieren',title:soldOut.title,disabled:soldOut.disabled,onSelect:()=>void toggleStatus(product,soldOut.update)},
                  ...(manager?[{label:'Archivieren',title:'Aus dem Shop und aus der Produktliste; nichts wird gelöscht',onSelect:()=>void setArchived([product],true)}]:[]),
                  'separator',
                  {label:'Löschen',danger:true,onSelect:()=>void removeProduct(product)},
                ]}/>
              </div></td>
            </tr>})}</tbody>
        </table>}
    </DataTable>
    <Sheet open={showProduct} onClose={closeProduct} dirty={productDirty} error={error||undefined} side="right" wide onSubmit={e=>void saveProduct(e)} className="product-sheet"
      leading={editing?.image_square_path?<img src={urlOf(editing.image_square_path)} alt=""/>:editing?.image_url?<img src={editing.image_url} alt=""/>:<Icon name="products" size={18}/>}
      title={editing?editing.name:'Neues Produkt'}
      subtitle={editing?`${editing.sku||'Keine SKU'} · ${categoryOf(editing.category_id)}`:'Wird beim Speichern angelegt'}
      note={editingId&&hellocashLinked.has(editingId)?<><Icon name="refresh" size={14}/>HelloCash wird beim Speichern abgeglichen</>:undefined}
      footer={close=><><Button variant="secondary" onClick={close}>Abbrechen</Button><Button type="submit" busy={saving} disabled={loadingProductOptionGroups}>Speichern</Button></>}>
      <section className="sheet-section"><h3>Grunddaten</h3><div className="form-grid">
        <label className="span-2">Name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
        <label>Kategorie<select value={form.category_id} onChange={e=>setForm({...form,category_id:e.target.value})}><option value="">Ohne Kategorie</option>{categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label>Slug<input value={form.slug} onChange={e=>setForm({...form,slug:e.target.value})} placeholder="wird automatisch erzeugt"/></label>
        <label className="span-2">Beschreibung<textarea value={form.description} onChange={e=>setForm({...form,description:e.target.value})} rows={3}/></label>
        <label>SKU / Artikelnummer<input value={form.sku} onChange={e=>setForm({...form,sku:e.target.value})}/></label>
        <label>EAN<input value={form.ean} onChange={e=>setForm({...form,ean:e.target.value})}/></label>
        <label>Einheit<select value={form.unit} onChange={e=>setForm({...form,unit:e.target.value})}><option value="piece">Stück</option><option value="kg">kg</option><option value="g">g</option><option value="liter">Liter</option><option value="portion">Portion</option></select></label>
      </div></section>
      <section className="sheet-section"><h3>Preis und Steuer</h3><div className="form-grid">
        <label>Bruttopreis (€)<input required type="number" min="0" step="0.01" value={form.price} onChange={e=>setForm({...form,price:e.target.value})}/>{grossCents>0&&<small className="field-hint">Netto {euro(Math.round(grossCents/(1+taxValue/100)))}</small>}</label>
        <label>Pfand (€)<input type="number" min="0" max="100" step="0.01" value={form.deposit} onChange={e=>setForm({...form,deposit:e.target.value})} placeholder="kein Pfand"/><small className="field-hint">Je Stück, nicht im Preis: im Shop „zzgl. Pfand“, auf dem Beleg eigene Position zu 19 % MwSt.; zählt nie in Preisformel, Einkaufspreis oder Deckungsbeitrag</small></label>
        <div className="field"><span className="field-label">MwSt.</span>
          <Segmented label="MwSt." options={TAX_OPTIONS} value={taxChoice} onChange={value=>setForm(withTax(value==='other'?(taxChoice==='other'?form.tax_rate:''):value))}/>
          {taxChoice==='other'&&<input type="number" aria-label="MwSt. in %" required min="0" max="100" step="0.01" value={form.tax_rate} onChange={e=>setForm(withTax(e.target.value))}/>}</div>
        <label>Einkaufspreis brutto (€)<input type="number" min="0" step="0.01" value={form.purchase_price_gross} onChange={e=>setForm({...form,purchase_price_gross:e.target.value,purchase_price:e.target.value?purchaseNetFromGross(e.target.value,taxValue):form.purchase_price})}/>{form.purchase_price_gross&&form.purchase_price?<small className="field-hint">Netto {euro(cents(form.purchase_price))} ohne {String(taxValue).replace('.',',')} % MwSt., gespeichert werden brutto und netto</small>:<small className="field-hint">wie vom Lieferanten, inkl. MwSt.</small>}</label>
        <label>Einkaufspreis netto (€)<input type="number" min="0" step="0.01" value={form.purchase_price} onChange={e=>setForm({...form,purchase_price:e.target.value,purchase_price_gross:''})}/></label>
        {manager&&<><label>Wareneinsatz netto (€)<input inputMode="decimal" value={form.food_cost} onChange={e=>setForm({...form,food_cost:e.target.value})} placeholder={editingMenu?'leer = Summe der Bestandteile':'leer = Einkaufspreis'}/></label>
          <label>{editingMenu?'Menü-Verpackung netto (€)':'Verpackung netto (€)'}<input inputMode="decimal" value={form.packaging_cost} onChange={e=>setForm({...form,packaging_cost:e.target.value})} placeholder={editingMenu?'zusätzlich zu den Bestandteilen':'leer = keine'}/></label></>}
      </div></section>
      {manager&&<section className="sheet-section product-photo-section"><h3>Foto</h3><p className="form-section-description">Mit der Kamera aufnehmen, hochladen oder aus der Mediathek wählen; dann für den Shop (4:3) und für Kacheln (1:1) zuschneiden. Die Bild-URL darunter bleibt der Rückfall ohne Foto.</p>
        <ProductPhotoField image={productImageOf(editing)} imageUrl={form.image_url.trim()} draft={photoDraft} onDraft={setPhotoDraft} urlOf={urlOf} loadMedia={loadMedia} disabled={saving} onEditing={onPhotoEditing}/>
        {onOpenMedia&&<p className="photo-note photo-library-link">Alle Fotos liegen unter Sortiment → Mediathek. {productDirty?'Erst speichern, dann dorthin wechseln.':<button type="button" className="link-button" onClick={()=>{closeProduct();onOpenMedia()}}>Zur Mediathek</button>}</p>}</section>}
      {manager&&<section className="sheet-section product-video-section"><h3>Video</h3><p className="form-section-description">Ein kurzes Video pro Produkt: mit der Handykamera aufnehmen, hochladen oder aus der Mediathek wählen. Der Shop zeigt es im Produktfenster mit Play-Taste.</p>
        <ProductVideoField video={productVideoOf(editing)} draft={videoDraft} onDraft={setVideoDraft} urlOf={videoUrlOf} loadMedia={loadLibrary} disabled={saving}/></section>}
      <section className="sheet-section product-image-section"><h3>{manager?'Bild-URL (Rückfall ohne Foto)':'Bild'}</h3><div className="product-image-row">
        <span className="thumb thumb-lg">{isWebUrl(form.image_url)?<img src={form.image_url.trim()} alt=""/>:<Icon name="image" size={20}/>}</span>
        <label className="product-image-url">Bild-URL<input value={form.image_url} onChange={e=>setForm({...form,image_url:e.target.value})} placeholder="https://…"/></label>
      </div></section>
      <section className="sheet-section"><h3>Optionen</h3><p className="form-section-description">Aktive Optionsgruppen für dieses Produkt auswählen. Ohne „auch bei Combos und Menüs anzeigen“ zeigt der Shop die Gruppe nur, wenn das Produkt einzeln bestellt wird, nicht im Menü.</p>
        {loadingProductOptionGroups?<p className="muted">Optionsgruppen werden geladen …</p>:optionGroups.length===0?<p className="muted">Keine aktiven Optionsgruppen vorhanden.</p>:<div className="option-group-selection">{optionGroups.map(group=><div className="option-group-choice-row" key={group.id}><label className="option-group-choice"><input type="checkbox" checked={selectedOptionGroupIds.includes(group.id)} onChange={()=>toggleOptionGroup(group.id)}/><span><strong>{group.name}</strong><small>{group.is_required?'Pflichtauswahl':'Optional'} · min. {group.min_selections} · max. {group.max_selections??'unbegrenzt'}</small>{group.description&&<small>{group.description}</small>}</span></label>{selectedOptionGroupIds.includes(group.id)&&<label className="option-group-choice-menus"><input type="checkbox" aria-label={`${group.name}: auch bei Combos und Menüs anzeigen`} checked={!notInMenuGroupIds.includes(group.id)} onChange={()=>toggleOptionGroupInMenus(group.id)}/> auch bei Combos und Menüs anzeigen</label>}</div>)}</div>}</section>
      <section className="sheet-section"><h3>Allergene & Zusatzstoffe</h3><ProductFoodSection info={foodInfo} draft={foodDraft?.draft??null} isMenu={editingMenu} onChange={draft=>foodDraft&&setFoodDraft({...foodDraft,draft})}/></section>
      <section className="sheet-section"><h3>Verfügbarkeit</h3>
        <Switch label="Einzeln im Shop" description={editingMenu?'Aus: Das Menü ist nicht im Shop.':'Aus: nur als Option anderer Produkte bestellbar.'} checked={form.is_available} onChange={e=>setForm({...form,is_available:e.target.checked})}/>
        <Switch label="Ausverkauft" description="Nirgends bestellbar, auch nicht als Option." checked={form.is_sold_out} onChange={e=>setForm({...form,is_sold_out:e.target.checked})}/>
        <Switch label="Bald verfügbar" description={manager?'Im Shop ausgegraut sichtbar, nirgends bestellbar (auch nicht an der Kasse), bis zum Datum. Ohne Datum, bis du es ausschaltest.':'Nur Inhaber und Admins können das ändern.'} disabled={!manager} checked={form.coming_soon} onChange={e=>setForm({...form,coming_soon:e.target.checked,available_from:e.target.checked?form.available_from:''})}/>
        {form.coming_soon&&<div className="form-grid"><label>Verfügbar ab<input type="date" disabled={!manager} min={soonMin} value={form.available_from} onChange={e=>setForm({...form,available_from:e.target.value})}/><small className="field-hint">{soonHint}</small></label></div>}
      </section>
      <section className="sheet-section"><h3>Lager</h3><div className="form-grid">
        <label>Bestand<input type="number" step="0.001" value={form.stock_quantity} onChange={e=>setForm({...form,stock_quantity:e.target.value})}/></label>
        <label>Mindestbestand<input type="number" min="0" step="0.001" value={form.minimum_stock} onChange={e=>setForm({...form,minimum_stock:e.target.value})}/></label>
      </div>
        <Switch label="Lagerbestand führen" checked={form.stock_management} onChange={e=>setForm({...form,stock_management:e.target.checked})}/>
        <Switch label="Negativen Bestand erlauben" checked={form.allow_negative_stock} onChange={e=>setForm({...form,allow_negative_stock:e.target.checked})}/>
      </section>
      {editingId&&manager&&<section className="sheet-section product-history"><h3>Verlauf</h3><AuditTimeline db={db} tenantId={tenantId} target={editingId}/></section>}
    </Sheet>
    <Sheet open={showOptions&&!!optionsProduct} onClose={closeOptions} side="right" wide title={optionsProduct?.name??''} subtitle="Extras & Optionen" className="options-sheet">
      {optionsProduct&&<ProductOptions tenantId={tenantId} productId={optionsProduct.id} productName={optionsProduct.name}/>}
    </Sheet>
  </div>;
}
