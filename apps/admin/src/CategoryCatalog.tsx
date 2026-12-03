import {useEffect,useState,type FormEvent} from 'react';
import {supabase} from './main';
import { CATALOG_CHANGED } from './sortimentAgentModel';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import Field, { Select } from './ui/Field';
import Icon from './ui/Icon';
import Sheet from './ui/Sheet';
import Switch from './ui/Switch';
type Category={id:string;name:string;slug:string;description:string|null;parent_id:string|null;is_active:boolean;sort_order:number};
// The edit pencil's form: name, description, parent, order and "Aktiv". The slug stays, so shop links keep working.
type CategoryForm={id:string;name:string;description:string;parentId:string;sortOrder:string;isActive:boolean};
function slugify(v:string){return v.toLowerCase().trim().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')}
const formOf=(c:Category):CategoryForm=>({id:c.id,name:c.name,description:c.description??'',parentId:c.parent_id??'',sortOrder:String(c.sort_order),isActive:c.is_active});
// The problem that keeps the form from saving, '' when none.
export function categoryFormProblem(form:CategoryForm){
  if(!form.name.trim())return 'Bitte einen Namen eingeben.';
  if(!/^\d+$/.test(form.sortOrder.trim())||Number(form.sortOrder)>2147483647)return 'Die Reihenfolge ist eine ganze Zahl ab 0.';
  return '';
}
// A category and everything below it cannot become its own parent.
function subtree(categories:Category[],id:string){const ids=new Set([id]);let grew=true;while(grew){grew=false;for(const c of categories)if(c.parent_id&&ids.has(c.parent_id)&&!ids.has(c.id)){ids.add(c.id);grew=true}}return ids}
export default function CategoryCatalog({tenantId,role=null,onChange}:{tenantId:string;role?:Role|null;onChange?:()=>void}){const db=supabase as any;const[categories,setCategories]=useState<Category[]>([]);const[name,setName]=useState('');const[parent,setParent]=useState('');const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  const[form,setForm]=useState<CategoryForm|null>(null);const[opened,setOpened]=useState<CategoryForm|null>(null);const[problem,setProblem]=useState('');const[savingEdit,setSavingEdit]=useState(false);
  const canEdit=!role||isManager(role);
  async function load(){const r=await db.from('categories').select('*').eq('tenant_id',tenantId).order('sort_order').order('name');if(r.error)setError(r.error.message);else setCategories(r.data??[])}useEffect(()=>{void load()},[tenantId]);useEffect(()=>{const reload=()=>void load();window.addEventListener(CATALOG_CHANGED,reload);return()=>window.removeEventListener(CATALOG_CHANGED,reload)},[tenantId]);async function add(e:FormEvent){e.preventDefault();if(!name.trim())return;setSaving(true);const r=await db.from('categories').insert({tenant_id:tenantId,name:name.trim(),slug:slugify(name),parent_id:parent||null,sort_order:categories.length,is_active:true});if(r.error)setError(r.error.message);else{setName('');setParent('');onChange?.();await load()}setSaving(false)}async function toggle(c:Category){const r=await db.from('categories').update({is_active:!c.is_active}).eq('tenant_id',tenantId).eq('id',c.id);if(r.error)setError(r.error.message);else{onChange?.();await load()}}async function remove(c:Category){if(!window.confirm(`Kategorie „${c.name}“ wirklich löschen?`))return;const r=await db.from('categories').delete().eq('tenant_id',tenantId).eq('id',c.id);if(r.error)setError(r.error.message);else{onChange?.();await load()}}
  function openEdit(c:Category){const f=formOf(c);setForm(f);setOpened(f);setProblem('')}
  function closeEdit(){setForm(null);setOpened(null);setProblem('')}
  function edit(patch:Partial<CategoryForm>){if(form){setForm({...form,...patch});setProblem('')}}
  // Owners and admins update the row (RLS categories_manager_update); the trigger 202611031001 audits the change.
  // RLS refuses other roles without an error, so a save that changed no row is reported as refused.
  async function saveEdit(e:FormEvent){e.preventDefault();if(!form||savingEdit)return;const p=categoryFormProblem(form);if(p){setProblem(p);return}
    setSavingEdit(true);
    const r=await db.from('categories').update({name:form.name.trim(),description:form.description.trim()||null,parent_id:form.parentId||null,sort_order:Number(form.sortOrder),is_active:form.isActive})
      .eq('tenant_id',tenantId).eq('id',form.id).select('id');
    setSavingEdit(false);
    if(r.error){setProblem(`Nicht gespeichert: ${r.error.message}`);return}
    if(!r.data?.length){setProblem('Nicht gespeichert: Nur Inhaber und Admins können Kategorien ändern.');return}
    closeEdit();onChange?.();await load()}
  const dirty=form!==null&&JSON.stringify(form)!==JSON.stringify(opened);
  const blocked=form?subtree(categories,form.id):new Set<string>();
  return <div><div className="tab-intro"><p>Kategorien für Speisekarte und Produktzuordnung verwalten.</p></div>{error&&<div className="error-banner">{error}</div>}<div className="product-table-wrap"><table className="product-table category-table"><thead><tr><th>Kategorie</th><th>Slug</th><th>Übergeordnet</th><th>Status</th><th/></tr></thead><tbody>{categories.map(c=><tr key={c.id}><td><strong>{c.name}</strong>{c.description&&<div className="muted">{c.description}</div>}</td><td>{c.slug}</td><td>{categories.find(x=>x.id===c.parent_id)?.name??'—'}</td><td><button className={`status-pill ${c.is_active?'on':'off'}`} onClick={()=>void toggle(c)}>{c.is_active?'Aktiv':'Inaktiv'}</button></td><td><div className="assortment-list-actions">{canEdit&&<button type="button" className="icon-btn" aria-label="Kategorie bearbeiten" title={`„${c.name}“ bearbeiten`} onClick={()=>openEdit(c)}><Icon name="edit" size={16}/></button>}<button className="icon-button danger" onClick={()=>void remove(c)}>Löschen</button></div></td></tr>)}</tbody></table></div><form className="option-new-group" onSubmit={add}><strong>Kategorie hinzufügen</strong><div className="option-add"><input required placeholder="z. B. Köfte" value={name} onChange={e=>setName(e.target.value)}/><select value={parent} onChange={e=>setParent(e.target.value)}><option value="">Keine übergeordnete Kategorie</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><button disabled={saving}>{saving?'…':'+ Kategorie'}</button></div></form>
    <Sheet open={form!==null} onClose={closeEdit} dirty={dirty} error={problem} title="Kategorie bearbeiten" subtitle={opened?.name} onSubmit={e=>void saveEdit(e)} className="category-edit"
      footer={requestClose=><><Button variant="ghost" onClick={requestClose}>Abbrechen</Button><Button type="submit" busy={savingEdit}>Speichern</Button></>}>
      {form&&<div className="category-edit-fields">
        <Field label="Name">{id=><input id={id} autoFocus required maxLength={120} value={form.name} onChange={e=>edit({name:e.target.value})}/>}</Field>
        <Field label="Beschreibung" hint="Optional, z. B. für die Speisekarte.">{(id,describedBy)=><textarea id={id} aria-describedby={describedBy} rows={3} value={form.description} onChange={e=>edit({description:e.target.value})}/>}</Field>
        <Field label="Übergeordnete Kategorie">{id=><Select id={id} value={form.parentId} onChange={e=>edit({parentId:e.target.value})}><option value="">Keine übergeordnete Kategorie</option>{categories.filter(c=>!blocked.has(c.id)).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</Field>
        <Field label="Reihenfolge" hint="Kleinere Zahlen stehen weiter oben.">{(id,describedBy)=><input id={id} aria-describedby={describedBy} inputMode="numeric" value={form.sortOrder} onChange={e=>edit({sortOrder:e.target.value})}/>}</Field>
        <Switch label="Aktiv" description="Inaktive Kategorien sind im Shop nicht sichtbar." checked={form.isActive} onChange={e=>edit({isActive:e.target.checked})}/>
      </div>}
    </Sheet></div>}
