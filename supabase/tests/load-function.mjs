// Loads an Edge Function module for a Node test: transpiles it and, recursively, the local modules it imports
// (relative paths with ".ts", as Deno wants them, e.g. ../_shared/messages/render.ts), each as a data: URL.
// No bundler, no network.
import {existsSync,readFileSync} from 'node:fs';
import ts from 'typescript';

const loaded=new Map();
function moduleUrl(file){
 const key=String(file);
 if(loaded.has(key))return loaded.get(key);
 let js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 js=js.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\2/g,(_,lead,quote,specifier)=>{
  const target=new URL(specifier,file);
  if(!/\.ts$/.test(target.pathname)||!existsSync(target))throw new Error(`cannot resolve ${specifier} from ${file}`);
  return `${lead}${quote}${moduleUrl(target)}${quote}`;
 });
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(key,url);
 return url;
}

// path relative to supabase/functions, e.g. 'order-notifications/notifications.ts'.
export const loadFunction=path=>import(moduleUrl(new URL(`../functions/${path}`,import.meta.url)));
