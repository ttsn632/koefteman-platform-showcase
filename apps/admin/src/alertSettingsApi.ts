// Client for the tenant-scoped, audited alert-settings RPCs (migration 202610101801). The admin UI
// uses exactly these calls, so an API or AI client with a member's JWT has the same capabilities.
import { normalizeAlertSettings, type AlertOrderType, type AlertSettings } from './newOrderAlerts';
export type AlertOverride={soundEnabled:boolean|null;orderTypes:AlertOrderType[]|null;repeatIntervalSeconds:number|null;volumePercent:number|null};
export type AlertDevice=AlertOverride&{deviceId:string;label:string;updatedAt:string|null;canEdit:boolean};
export type AlertSettingsState={tenant:AlertSettings;device:AlertDevice|null;effective:AlertSettings;devices:AlertDevice[];canEditTenant:boolean;canEditDevice:boolean};
export type AlertSettingsPatch=Partial<AlertSettings>;
export type AlertDevicePatch=Partial<AlertOverride>&{label?:string};

const DEVICE_KEY='admin-alert-device-id';
let memoryDeviceId='';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(){
 if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
 const b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]&0x0f|0x40;b[8]=b[8]&0x3f|0x80;
 const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
 return`${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

// A random id per browser identifies this screen for device overrides; it carries no personal data.
export function alertDeviceId(){
 try{const saved=localStorage.getItem(DEVICE_KEY);if(saved&&UUID.test(saved))return saved}catch{}
 if(!memoryDeviceId)memoryDeviceId=uuid();
 try{localStorage.setItem(DEVICE_KEY,memoryDeviceId)}catch{}
 return memoryDeviceId;
}

function toState(raw:any):AlertSettingsState{
 const device=(d:any):AlertDevice=>({deviceId:String(d.deviceId),label:String(d.label??''),soundEnabled:d.soundEnabled??null,orderTypes:d.orderTypes??null,repeatIntervalSeconds:d.repeatIntervalSeconds??null,volumePercent:d.volumePercent??null,updatedAt:d.updatedAt??null,canEdit:d.canEdit===true});
 return{tenant:normalizeAlertSettings(raw?.tenant),device:raw?.device?device(raw.device):null,effective:normalizeAlertSettings(raw?.effective),
  devices:Array.isArray(raw?.devices)?raw.devices.map(device):[],canEditTenant:raw?.canEditTenant===true,canEditDevice:raw?.canEditDevice===true};
}

async function call(db:any,fn:string,args:Record<string,unknown>){
 const{data,error}=await db.rpc(fn,args);
 if(error)throw new Error(error.message);
 return data;
}

export async function loadAlertSettings(db:any,tenantId:string){
 return toState(await call(db,'get_kitchen_alert_settings_v1',{p_tenant_id:tenantId,p_device_id:alertDeviceId()}));
}
export async function saveTenantAlertSettings(db:any,tenantId:string,patch:AlertSettingsPatch){
 await call(db,'set_kitchen_alert_settings_v1',{p_tenant_id:tenantId,p_settings:patch,p_source:'admin_ui'});
}
export async function saveDeviceAlertSettings(db:any,tenantId:string,patch:AlertDevicePatch,deviceId=alertDeviceId()){
 return toState(await call(db,'set_kitchen_alert_device_settings_v1',{p_tenant_id:tenantId,p_device_id:deviceId,p_settings:patch,p_source:'admin_ui'}));
}
export async function removeAlertDevice(db:any,tenantId:string,deviceId:string){
 await call(db,'remove_kitchen_alert_device_v1',{p_tenant_id:tenantId,p_device_id:deviceId,p_source:'admin_ui'});
}

