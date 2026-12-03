import { useEffect, useState } from 'react';
import { supabase } from './main';
import { useUstaChanged } from './useUstaChanged';
import { loadDeliverySettings, saveDeliverySettings, toForm, type DeliverySettings as Saved, type ZoneForm as Zone } from './deliverySettingsModel';

export default function DeliverySettings({tenantId}:{tenantId:string}){
  const db=supabase as any;
  const[isEnabled,setIsEnabled]=useState(false);
  const[zones,setZones]=useState<Zone[]>([]);
  const[loaded,setLoaded]=useState(false);
  const[saving,setSaving]=useState(false);
  const[message,setMessage]=useState('');

  function show(settings:Saved){const form=toForm(settings);setIsEnabled(form.isEnabled);setZones(form.zones);setLoaded(true)}
  async function load(){
    setLoaded(false);setMessage('');
    const{settings,error}=await loadDeliverySettings(db,tenantId);
    if(error||!settings){setMessage(error??'');return}
    show(settings);
  }
  useEffect(()=>{void load()},[tenantId]);
  // A card of Usta confirmed in the chat (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md): the form shows what was saved.
  const ustaChanged=useUstaChanged('delivery');
  useEffect(()=>{if(ustaChanged)void load()},[ustaChanged]);

  function updateZone(id:string,patch:Partial<Zone>){setZones(current=>current.map(zone=>zone.id===id?{...zone,...patch}:zone))}
  function addZone(){setZones(current=>[...current,{id:crypto.randomUUID(),name:`Liefergebiet ${current.length+1}`,postal_codes:'',delivery_fee:'0',minimum_order:'0',is_active:true}])}

  // One RPC call: everything is saved or, on any error, nothing (DEV-011 D-13).
  async function save(){
    setSaving(true);setMessage('');
    const{settings,error}=await saveDeliverySettings(db,tenantId,loaded,isEnabled,zones);
    if(error||!settings){setMessage(error??'');setSaving(false);return}
    show(settings);setMessage('Liefergebiete gespeichert.');setSaving(false);
  }

  return <section className="settings-card">
    <h2>Lieferung</h2><p>Lege mehrere Liefergebiete mit eigener Liefergebühr und eigenem Mindestbestellwert an.</p>
    <div className="form-grid"><label className="span-2"><span><input type="checkbox" checked={isEnabled} onChange={e=>setIsEnabled(e.target.checked)}/> Lieferung aktiv</span></label></div>
    {zones.map((zone,index)=><div className="settings-card" key={zone.id} style={{marginTop:16}}>
      <div className="settings-actions"><strong>Liefergebiet {index+1}</strong><button type="button" onClick={()=>setZones(current=>current.filter(item=>item.id!==zone.id))}>Entfernen</button></div>
      <div className="form-grid">
        <label className="span-2">Name<input placeholder="z. B. Würzburg Zentrum" value={zone.name} onChange={e=>updateZone(zone.id,{name:e.target.value})}/></label>
        <label className="span-2">Liefer-PLZ, mit Komma trennen<input placeholder="97070, 97072, 97074" value={zone.postal_codes} onChange={e=>updateZone(zone.id,{postal_codes:e.target.value})}/></label>
        <label>Liefergebühr in €<input inputMode="decimal" value={zone.delivery_fee} onChange={e=>updateZone(zone.id,{delivery_fee:e.target.value})}/></label>
        <label>Mindestbestellwert in €<input inputMode="decimal" value={zone.minimum_order} onChange={e=>updateZone(zone.id,{minimum_order:e.target.value})}/></label>
        <label className="span-2"><span><input type="checkbox" checked={zone.is_active} onChange={e=>updateZone(zone.id,{is_active:e.target.checked})}/> Liefergebiet aktiv</span></label>
      </div>
    </div>)}
    <div className="settings-actions" style={{marginTop:16}}><button type="button" onClick={addZone}>+ Liefergebiet hinzufügen</button></div>
    <div className="settings-actions"><span>{message}</span>{!loaded&&message&&<button type="button" onClick={()=>void load()}>Neu laden</button>}<button type="button" disabled={saving||!loaded} onClick={()=>void save()}>{saving?'Bitte warten …':'Lieferung speichern'}</button></div>
  </section>
}
