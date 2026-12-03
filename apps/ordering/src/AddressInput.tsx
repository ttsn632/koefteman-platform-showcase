import { KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { ADDRESS_ATTRIBUTION, ADDRESS_INPUT_MIN, addressHint, addressLine, addressLookupEnabled, lookUpAddress, newPlacesSession, suggestAddresses, type AddressSuggestion, type LookedUpAddress, type PostalPlace } from './addressAutocomplete';

// The "Straße & Hausnummer" field of the delivery address. Switched off (no key on the Worker) it is the plain input
// it always was; switched on it suggests addresses while the customer types. Choosing one fills street, house number,
// postal code and city, and every field stays editable. onSelect fills PLZ and Ort and answers what those fields now hold.
export function StreetAddressInput({tenantId,label,className,value,onChange,onSelect}:{tenantId:string;label:string;className:string;value:string;onChange:(value:string)=>void;onSelect:(address:LookedUpAddress)=>PostalPlace}){
  const [enabled,setEnabled]=useState(false);
  const [suggestions,setSuggestions]=useState<AddressSuggestion[]>([]);
  const [open,setOpen]=useState(false);
  const [active,setActive]=useState(-1);
  const [hint,setHint]=useState('');
  const session=useRef<string|null>(null);
  const pending=useRef<AbortController|null>(null);
  const timer=useRef<number|undefined>(undefined);
  // Bumped on every keystroke: a selection that resolves after the customer typed on is dropped.
  const edits=useRef(0);
  const input=useRef<HTMLInputElement>(null);
  const listId=useId();
  useEffect(()=>{let live=true;void addressLookupEnabled().then(on=>{if(live)setEnabled(on)});return()=>{live=false}},[]);
  useEffect(()=>stop,[]);

  function stop(){window.clearTimeout(timer.current);pending.current?.abort()}
  function close(){setOpen(false);setActive(-1)}
  function leave(){stop();close()}
  function query(text:string){
    stop();
    if(text.trim().length<ADDRESS_INPUT_MIN){setSuggestions([]);close();return}
    timer.current=window.setTimeout(()=>{
      const controller=new AbortController();pending.current=controller;
      session.current??=newPlacesSession();
      void suggestAddresses(tenantId,text,session.current,controller.signal).then(list=>{
        if(controller.signal.aborted)return;
        setSuggestions(list??[]);setActive(-1);setOpen(Boolean(list?.length));
      },()=>{});
    },250);
  }
  function change(text:string){edits.current++;onChange(text);setHint('');if(enabled)query(text)}
  async function choose(suggestion:AddressSuggestion){
    leave();setSuggestions([]);
    const token=session.current??newPlacesSession();session.current=null;
    const edit=++edits.current;
    onChange(suggestion.mainText);
    const address=await lookUpAddress(tenantId,suggestion.placeId,token).catch(()=>null);
    if(edit!==edits.current)return;
    if(!address){setHint('Die Adresse konnte nicht übernommen werden. Bitte gib PLZ und Ort von Hand ein.');return}
    if(address.street)onChange(addressLine(address));
    setHint(addressHint(address,onSelect(address)));
    if(!address.houseNumber)input.current?.focus();
  }
  function keyDown(event:KeyboardEvent<HTMLInputElement>){
    if(event.key==='Escape'){if(open)event.preventDefault();leave();return}
    if(!open||!suggestions.length)return;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      const step=event.key==='ArrowDown'?1:-1;
      // -1 is the typed text itself, between the last and the first suggestion.
      setActive(index=>{const next=index+step;return next< -1?suggestions.length-1:next>=suggestions.length?-1:next});
    }else if(event.key==='Enter'&&active>=0){event.preventDefault();void choose(suggestions[active])}
  }

  const optionId=(index:number)=>`${listId}-${index}`;
  // The suggestions sit outside the <label>: a label holds only its own field, no list of choices.
  return <div className={`${className} address-combobox`}>
    <div className="address-anchor">
      <label><span>{label}</span><input ref={input} value={value} onChange={e=>change(e.target.value)} onKeyDown={keyDown} onBlur={leave} autoComplete="street-address"
        {...(enabled?{role:'combobox','aria-autocomplete':'list' as const,'aria-expanded':open,'aria-controls':open?listId:undefined,'aria-activedescendant':open&&active>=0?optionId(active):undefined}:{})}/></label>
      {open&&<div className="address-suggestions">
        <ul id={listId} role="listbox" aria-label="Adressvorschläge">{suggestions.map((s,index)=><li key={s.placeId} id={optionId(index)} role="option" aria-selected={index===active}
          className={index===active?'active':''} onMouseDown={e=>e.preventDefault()} onClick={()=>void choose(s)}><strong>{s.mainText}</strong>{s.secondaryText&&<span>{s.secondaryText}</span>}</li>)}</ul>
        <p className="address-attribution">{ADDRESS_ATTRIBUTION}</p>
      </div>}
    </div>
    {hint&&<span className="address-hint" role="status">{hint}</span>}
  </div>;
}
