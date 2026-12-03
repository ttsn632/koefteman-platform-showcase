import { useEffect, useState } from 'react';
import { supabase } from './main';

// DEV-017: the tenant's own alert e-mail and its current system status. Uses the same audited RPCs an
// API client or AI agent would call (get_/set_tenant_alert_settings_v1, ops_health_v1); p_source
// records the channel. Owners and admins only; other roles do not see this section.
type Health={checkoutStuck:number;checkoutNeedsReview:number;paymentAlertsOpen:number;outboxFailed:number;outboxStuck:number;ordersUnacknowledged:number;reconciliationOverdue:number;generatedAt:string};

const healthLabels:Array<[keyof Health,string]>=[
  ['checkoutStuck','Online-Zahlungen ohne Abschluss'],
  ['checkoutNeedsReview','Zahlungen, die geprüft werden müssen'],
  ['paymentAlertsOpen','Zahlungshinweise ohne Entscheidung'],
  ['outboxFailed','Fehlgeschlagene Bestell-E-Mails (24 Std.)'],
  ['outboxStuck','Hängende Bestell-E-Mails'],
  ['ordersUnacknowledged','Nicht angenommene Bestellungen'],
  ['reconciliationOverdue','Überfälliger Zahlungsabgleich'],
];

export default function OpsAlertSettings({tenantId}:{tenantId:string}){
  const db=supabase as any;
  const[visible,setVisible]=useState(false);
  const[canEdit,setCanEdit]=useState(false);
  const[alertEmail,setAlertEmail]=useState('');
  const[deliveryFailedAt,setDeliveryFailedAt]=useState<string|null>(null);
  const[health,setHealth]=useState<Health|null>(null);
  const[saving,setSaving]=useState(false);
  const[message,setMessage]=useState('');

  async function load(){
    const{data,error}=await db.rpc('get_tenant_alert_settings_v1',{p_tenant_id:tenantId});
    if(error){setVisible(false);return}
    setVisible(true);setCanEdit(data.canEdit===true);setAlertEmail(data.alertEmail??'');setDeliveryFailedAt(data.alertDeliveryFailedAt??null);
    const status=await db.rpc('ops_health_v1',{p_tenant_id:tenantId});
    setHealth(status.error?null:status.data);
  }
  useEffect(()=>{void load()},[tenantId]);

  async function save(){
    setSaving(true);setMessage('');
    const{data,error}=await db.rpc('set_tenant_alert_settings_v1',{p_tenant_id:tenantId,p_settings:{alertEmail:alertEmail.trim()||null},p_source:'admin_ui'});
    if(error)setMessage(error.code==='22023'?'Bitte eine gültige E-Mail-Adresse eingeben oder das Feld leeren.':error.message);
    else{setAlertEmail(data.alertEmail??'');setDeliveryFailedAt(data.alertDeliveryFailedAt??null);setMessage('Alarm-Einstellungen gespeichert.')}
    setSaving(false);
  }

  if(!visible)return null;
  const open=health?healthLabels.filter(([key])=>Number(health[key])>0):[];
  return <section className="settings-card"><h2>Betriebsalarme</h2>
    <p>Die Plattform überwacht Zahlungen, Bestell-E-Mails und Bestellannahme. Trägst du hier eine Adresse ein, bekommt sie zusätzlich eine kurze E-Mail, sobald bei deinem Betrieb etwas hängt. Leer lassen, wenn nur der Plattformbetreiber benachrichtigt werden soll.</p>
    <div className="form-grid"><label className="span-2">E-Mail für Betriebsalarme (optional)<input type="email" value={alertEmail} placeholder="alarm@dein-restaurant.de" disabled={!canEdit} onChange={e=>setAlertEmail(e.target.value)}/></label></div>
    {deliveryFailedAt&&<p role="alert"><strong>Alarm-Adresse nicht zustellbar.</strong> Der letzte Alarm an diese Adresse ist am {new Date(deliveryFailedAt).toLocaleString('de-DE')} fehlgeschlagen. Bitte die Adresse prüfen oder ändern.</p>}
    <div className="settings-actions"><span>{message}</span><button type="button" disabled={saving||!canEdit} onClick={()=>void save()}>{saving?'Bitte warten …':'Alarm-Einstellungen speichern'}</button></div>
    <h2 style={{marginTop:24}}>Systemstatus</h2>
    {!health?<p>Status derzeit nicht abrufbar.</p>:open.length?<ul>{open.map(([key,label])=><li key={key}>{label}: <strong>{health[key]}</strong></li>)}</ul>:<p>Keine offenen Punkte.</p>}
  </section>;
}
