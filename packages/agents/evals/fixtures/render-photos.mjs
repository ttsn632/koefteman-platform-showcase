#!/usr/bin/env node
// Renders the photo fixtures (menu-photo*.png) from their text (menu-photo*.txt) with headless Chrome: a printed menu
// on paper, slightly rotated, as a phone photo would show it. A "[Preis verdeckt]" in the text becomes a price under a
// stain the model cannot read. Run after changing a text: node fixtures/render-photos.mjs [path-to-chrome]
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE=fileURLToPath(new URL('.',import.meta.url));
const chrome=process.argv[2]??process.env.CHROME??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;');
const work=mkdtempSync(join(tmpdir(),'usta-photos-'));
for(const name of ['menu-photo','menu-photo-covered']){
 const lines=readFileSync(join(HERE,`${name}.txt`),'utf8').trimEnd().split('\n');
 const body=lines.map(l=>{
  if(!l.trim())return '<div class="gap"></div>';
  const m=/^(\s*)(.*?)\s*\.{3,}\s*(.+)$/.exec(l);
  if(m){const price=m[3]==='[Preis verdeckt]'?'<span class="stain">18,50</span>':esc(m[3]);return `<div class="row"><span>${esc(m[2])}</span><span class="dots"></span><span>${price}</span></div>`}
  if(/^\s+/.test(l))return `<div class="note">${esc(l.trim())}</div>`;
  return /^[A-ZÄÖÜ ]+$/.test(l)?`<h2>${esc(l)}</h2>`:`<div class="sub">${esc(l)}</div>`;
 }).join('\n');
 const html=`<!doctype html><meta charset="utf-8"><style>
 body{margin:0;background:#6b5a48;display:flex;justify-content:center;align-items:center;height:1100px}
 .paper{width:620px;padding:44px 52px;background:#f7f1e3;transform:rotate(-1.6deg);box-shadow:0 12px 30px rgba(0,0,0,.45);font:22px Georgia,serif;color:#2a2118}
 h2{font:bold 26px Georgia,serif;letter-spacing:2px;margin:18px 0 6px;border-bottom:1px solid #8a7a66}
 .sub{font-style:italic;text-align:center;margin-bottom:4px}.row{display:flex;gap:8px;margin:5px 0}.dots{flex:1;border-bottom:2px dotted #8a7a66;margin-bottom:6px}
 .note{font-size:17px;color:#5c4f40;margin:-2px 0 4px 14px}.gap{height:8px}
 .stain{position:relative}.stain::after{content:"";position:absolute;left:-10px;top:-8px;width:78px;height:40px;border-radius:45%;background:radial-gradient(#4a3524,#5d4330 60%,rgba(93,67,48,.85))}
 </style><div class="paper">${body}</div>`;
 const file=join(work,`${name}.html`);
 writeFileSync(file,html);
 execFileSync(chrome,['--headless=new','--disable-gpu','--hide-scrollbars','--window-size=800,1100',`--screenshot=${join(HERE,`${name}.png`)}`,`file://${file}`],{stdio:'ignore'});
 console.log(`${name}.png`);
}
rmSync(work,{recursive:true,force:true});
