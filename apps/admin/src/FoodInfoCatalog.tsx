import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { supabase } from './main';
import FoodInfoFields, { FoodBlockers } from './FoodInfoFields';
import { codesLabel, draftFrom, goLiveReady, loadFoodInfo, missingSummary, saveAdditives, saveOptionItemFood, saveProductFood, type Additive, type Declaration, type FoodDraft, type FoodInfo } from './foodInfo';

type Editing={kind:'product'|'item';id:string;draft:FoodDraft};

function Codes({info,decl}:{info:FoodInfo;decl:Declaration|null}){
 return decl?<span className="food-codes">{codesLabel(info,decl)}</span>:<span className="status-pill off food-missing">Angaben fehlen</span>;
}

// Sortiment → "Allergene & Zusatzstoffe": go-live checklist, declarations of products and free-text option
// items, the tenant's additive list and the legal allergen list. Every change goes through the audited RPCs.
export default function FoodInfoCatalog({tenantId}:{tenantId:string}){
 const db=supabase as any;
 const[info,setInfo]=useState<FoodInfo|null>(null),[error,setError]=useState(''),[saving,setSaving]=useState(false),[onlyMissing,setOnlyMissing]=useState(false);
 const[editing,setEditing]=useState<Editing|null>(null),[names,setNames]=useState<Record<string,string>>({}),[newCode,setNewCode]=useState(''),[newName,setNewName]=useState('');
 async function load(){try{setInfo(await loadFoodInfo(db,tenantId));setError('')}catch(e){setError(e instanceof Error?e.message:String(e))}}
 useEffect(()=>{setInfo(null);setEditing(null);void load()},[tenantId]);
 async function run(action:()=>Promise<void>){setSaving(true);setError('');try{await action();await load();return true}catch(e){setError(e instanceof Error?e.message:String(e));return false}finally{setSaving(false)}}
 async function saveEditing(){if(!editing)return;const{kind,id,draft}=editing;if(await run(()=>kind==='product'?saveProductFood(db,tenantId,id,draft):saveOptionItemFood(db,tenantId,id,draft)))setEditing(null)}
 async function addAdditive(e:FormEvent){e.preventDefault();if(await run(()=>saveAdditives(db,tenantId,[{code:newCode.trim(),name:newName.trim()}]))){setNewCode('');setNewName('')}}
 async function renameAdditive(a:Additive){const name=(names[a.code]??a.name).trim();if(name===a.name)return;if(await run(()=>saveAdditives(db,tenantId,[{code:a.code,name}])))setNames(n=>{const next={...n};delete next[a.code];return next})}
 if(!info)return <div>{error?<div className="error-banner">{error}</div>:<div className="catalog-empty">Lade Allergene und Zusatzstoffe …</div>}</div>;
 const edit=(kind:Editing['kind'],id:string,decl:Declaration|null)=>info.canEdit&&<button className="icon-button" onClick={()=>setEditing({kind,id,draft:draftFrom(decl)})}>Bearbeiten</button>;
 const editor=(kind:Editing['kind'],id:string,colSpan:number)=>editing?.kind===kind&&editing.id===id&&<tr className="food-editor-row"><td colSpan={colSpan}><FoodInfoFields allergens={info.allergens} additives={info.additives} draft={editing.draft} onChange={draft=>setEditing({...editing,draft})} disabled={saving}/><div className="option-editor-actions"><button type="button" className="secondary" onClick={()=>setEditing(null)}>Abbrechen</button><button type="button" disabled={saving} onClick={()=>void saveEditing()}>{saving?'Speichern …':'Angaben speichern'}</button></div></td></tr>;
 const products=info.products.filter(p=>!onlyMissing||!p.declaration);
 const items=info.optionItems.filter(i=>!onlyMissing||!i.declaration);
 return <div className="food-catalog">
  <div className="tab-intro"><p>Pflichtangaben nach LMIV, die Kunden vor der Bestellung im Shop sehen.</p></div>
  {error&&<div className="error-banner">{error}</div>}
  {goLiveReady(info)?<div className="food-golive ok"><strong>Go-live-Check: Allergene & Zusatzstoffe vollständig.</strong><span>Alle verfügbaren Produkte und aktiven Optionen haben geprüfte Angaben.</span></div>:<div className="food-golive missing"><strong>Go-live-Check: {missingSummary(info)}.</strong><FoodBlockers info={info}/><label className="check"><input type="checkbox" checked={onlyMissing} onChange={e=>setOnlyMissing(e.target.checked)}/> Nur fehlende anzeigen</label></div>}
  {!info.canEdit&&<p className="muted">Nur Inhaber und Admins können Angaben ändern.</p>}
  <section className="settings-card"><h2>Produkte</h2><div className="product-table-wrap"><table className="product-table"><thead><tr><th>Produkt</th><th>Status</th><th>Angaben</th><th/></tr></thead><tbody>{products.map(p=><Fragment key={p.productId}><tr><td><strong>{p.name}</strong></td><td>{p.isAvailable?'Im Shop':<span className="muted">Nur als Option</span>}</td><td><Codes info={info} decl={p.declaration}/></td><td>{edit('product',p.productId,p.declaration)}</td></tr>{editor('product',p.productId,4)}</Fragment>)}{!products.length&&<tr><td colSpan={4} className="muted">Keine Produkte.</td></tr>}</tbody></table></div></section>
  <section className="settings-card"><h2>Extras & Optionen</h2><p className="form-section-description">Optionen aus dem Sortiment übernehmen die Angaben ihres Produkts. Freie Optionen bekommen eigene Angaben.</p><div className="product-table-wrap"><table className="product-table"><thead><tr><th>Option</th><th>Gruppe</th><th>Angaben</th><th/></tr></thead><tbody>{items.map(i=><Fragment key={i.itemId}><tr><td><strong>{i.name}</strong>{!i.isActive&&<small>Inaktiv</small>}{i.linkedProductId&&<small>Angaben vom Produkt</small>}</td><td>{i.groupName}</td><td><Codes info={info} decl={i.declaration}/></td><td>{i.linkedProductId?<button className="icon-button" disabled={!info.canEdit} onClick={()=>{const p=info.products.find(x=>x.productId===i.linkedProductId);setEditing({kind:'product',id:i.linkedProductId!,draft:draftFrom(p?.declaration??null)});setOnlyMissing(false)}}>Produkt bearbeiten</button>:edit('item',i.itemId,i.declaration)}</td></tr>{editor('item',i.itemId,4)}</Fragment>)}{!items.length&&<tr><td colSpan={4} className="muted">Keine Optionen.</td></tr>}</tbody></table></div></section>
  <section className="settings-card"><h2>Zusatzstoffe</h2><p className="form-section-description">Kennzeichnungspflichtige Zusatzstoffe mit ihrer Nummer auf der Speisekarte. Inaktive werden nicht mehr zur Auswahl angeboten; verwendete können nur deaktiviert werden.</p><div className="product-table-wrap"><table className="product-table"><thead><tr><th>Nr.</th><th>Bezeichnung</th><th>Status</th><th/></tr></thead><tbody>{info.additives.map(a=><tr key={a.code}><td><span className="food-code">{a.code}</span></td><td>{info.canEdit?<input aria-label={`Bezeichnung ${a.code}`} value={names[a.code]??a.name} onChange={e=>setNames({...names,[a.code]:e.target.value})} onBlur={()=>void renameAdditive(a)}/>:a.name}{a.inUse&&<small>In Verwendung</small>}</td><td><button className={`status-pill ${a.active?'on':'off'}`} disabled={!info.canEdit||saving} onClick={()=>void run(()=>saveAdditives(db,tenantId,[{code:a.code,active:!a.active}]))}>{a.active?'Aktiv':'Inaktiv'}</button></td><td>{info.canEdit&&!a.inUse&&<button className="icon-button danger" disabled={saving} onClick={()=>void run(()=>saveAdditives(db,tenantId,[{code:a.code,remove:true}]))}>Entfernen</button>}</td></tr>)}</tbody></table></div>{info.canEdit&&<form className="food-additive-new" onSubmit={addAdditive}><label>Nr.<input required inputMode="numeric" pattern="[1-9][0-9]{0,2}" value={newCode} onChange={e=>setNewCode(e.target.value)}/></label><label>Bezeichnung<input required maxLength={120} value={newName} onChange={e=>setNewName(e.target.value)} placeholder="z. B. mit Nitritpökelsalz"/></label><button disabled={saving}>Hinzufügen</button></form>}</section>
  <section className="settings-card"><h2>Die 14 Hauptallergene</h2><p className="form-section-description">Gesetzlich festgelegt (LMIV Anhang II), Kürzel wie auf der Speisekarte.</p><dl className="food-legend">{info.allergens.map(a=><div key={a.code}><dt><span className="food-code">{a.label}</span> {a.name}</dt><dd>{a.description}</dd></div>)}</dl></section>
 </div>;
}

