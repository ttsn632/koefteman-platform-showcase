import { BLOCKED_HINT, blockingNames, toggleCode, type Additive, type Allergen, type FoodDraft, type FoodInfo } from './foodInfo';

// Allergen and additive editor for one product or option item. Nothing counts as declared until the
// confirmation is ticked; an unconfirmed item cannot be ordered in the shop and is listed in the go-live checklist.
export default function FoodInfoFields({allergens,additives,draft,onChange,disabled=false}:{allergens:Allergen[];additives:Additive[];draft:FoodDraft;onChange:(draft:FoodDraft)=>void;disabled?:boolean}){
 const offered=additives.filter(a=>a.active||draft.additives.includes(a.code));
 return <div className="food-fields">
  <label className={`food-confirm ${draft.declared?'ok':'missing'}`}><input type="checkbox" disabled={disabled} checked={draft.declared} onChange={e=>onChange({...draft,declared:e.target.checked})}/><span><strong>Angaben vollständig und geprüft</strong><small>{draft.declared?(draft.allergens.length||draft.additives.length?'Der Shop zeigt die markierten Allergene und Zusatzstoffe.':'Der Shop zeigt: enthält keine der 14 Hauptallergene und keine kennzeichnungspflichtigen Zusatzstoffe.'):'Ohne Bestätigung steht im Shop „Allergenangaben fehlen – derzeit nicht bestellbar“.'}</small></span></label>
  <div className="food-group"><strong>Allergene (LMIV Anhang II)</strong><div className="food-grid">{allergens.map(a=><label className="food-choice" key={a.code} title={a.description}><input type="checkbox" disabled={disabled} checked={draft.allergens.includes(a.code)} onChange={()=>onChange({...draft,allergens:toggleCode(draft.allergens,a.code)})}/><span className="food-code">{a.label}</span><span>{a.name}</span></label>)}</div></div>
  <div className="food-group"><strong>Zusatzstoffe</strong>{offered.length?<div className="food-grid">{offered.map(a=><label className="food-choice" key={a.code}><input type="checkbox" disabled={disabled} checked={draft.additives.includes(a.code)} onChange={()=>onChange({...draft,additives:toggleCode(draft.additives,a.code)})}/><span className="food-code">{a.code}</span><span>{a.name}{!a.active&&' (inaktiv)'}</span></label>)}</div>:<p className="muted">Keine Zusatzstoffe angelegt.</p>}</div>
 </div>;
}

// Go-live check: exactly which products and options cannot be ordered until they are declared.
export function FoodBlockers({info}:{info:FoodInfo}){
 const{products,options}=blockingNames(info);
 return <div className="food-blockers"><span>{BLOCKED_HINT}</span>
  {products.length>0&&<p><strong>Produkte:</strong> {products.join(', ')}</p>}
  {options.length>0&&<p><strong>Optionen:</strong> {options.join(', ')}</p>}
 </div>;
}

// The allergen section of the product dialog. A menu needs no declaration of its own (docs/MENUES.md): the shop shows
// the information of the chosen products and options, so the dialog shows a note instead of the editor.
export function ProductFoodSection({info,draft,isMenu,onChange}:{info:FoodInfo|null;draft:FoodDraft|null;isMenu:boolean;onChange:(draft:FoodDraft)=>void}){
 if(isMenu)return <p className="form-section-description">Aus den Bestandteilen: Ein Menü braucht keine eigenen Angaben. Der Shop zeigt die Allergene und Zusatzstoffe der gewählten Produkte und Optionen.</p>;
 if(!info||!draft)return <p className="muted">Angaben werden geladen …</p>;
 return <>{!info.canEdit&&<p className="form-section-description">Nur Inhaber und Admins können diese Angaben ändern.</p>}<FoodInfoFields allergens={info.allergens} additives={info.additives} draft={draft} onChange={onChange} disabled={!info.canEdit}/></>;
}
