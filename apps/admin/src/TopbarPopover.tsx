import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useCommandIntent, type CommandIntent } from './commandIntent';
import Icon from './ui/Icon';

// A chip in the header bar that opens a panel below it. A tap outside the chip and panel, or Escape, closes it;
// children given as a function get `close` for actions that leave the panel (e.g. a link to another view). The chip
// shows a caret (the acceptance chip) unless caret is false (the alarm chip). intent: the ⌘K command that opens it.
export default function TopbarPopover({className='',chipClassName='',label,title,panelLabel,caret=true,intent,children}:{intent?:CommandIntent;className?:string;chipClassName?:string;label:ReactNode;title?:string;panelLabel:string;caret?:boolean;children:ReactNode|((close:()=>void)=>ReactNode)}){
 const[open,setOpen]=useState(false);const ref=useRef<HTMLDivElement>(null);const panelId=useId();
 useCommandIntent(intent??'pauseAcceptance',()=>setOpen(true),{ready:!!intent});
 useEffect(()=>{if(!open)return;const onDown=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setOpen(false)};const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('.cmdk')){e.stopPropagation();setOpen(false)}};
  document.addEventListener('pointerdown',onDown);window.addEventListener('keydown',onKey,true);return()=>{document.removeEventListener('pointerdown',onDown);window.removeEventListener('keydown',onKey,true)}},[open]);
 return <div ref={ref} className={`topbar-popover ${className}`}>
  <button type="button" className={`topbar-chip ${chipClassName}`} aria-expanded={open} aria-controls={panelId} title={title} onClick={()=>setOpen(o=>!o)}>{label}{caret&&<span className="topbar-chip-caret" aria-hidden="true"><Icon name="caret" size={14}/></span>}</button>
  {open&&<div id={panelId} className="topbar-panel" role="region" aria-label={panelLabel}>{typeof children==='function'?children(()=>setOpen(false)):children}</div>}
 </div>;
}
