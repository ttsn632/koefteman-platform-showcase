// Loads a TypeScript module of this package for a test: transpiles it and, recursively, the relative modules it
// imports, each as a data: URL; npm packages it imports resolve to their ESM entry in node_modules. No bundler, no network.
import {existsSync,readFileSync} from 'node:fs';
import ts from 'typescript';

// The entry of an installed package or one of its exported subpaths (exports import/default, else main or module for
// the package itself; a '*' pattern is filled in), found from the importing file.
export function packageUrl(specifier,from){
 const name=specifier.startsWith('@')?specifier.split('/').slice(0,2).join('/'):specifier.split('/')[0];
 const subpath='.'+specifier.slice(name.length);
 for(let dir=new URL('./',from);dir.pathname!=='/';dir=new URL('../',dir)){
  const manifest=new URL(`node_modules/${name}/package.json`,dir);
  if(!existsSync(manifest))continue;
  const pkg=JSON.parse(readFileSync(manifest,'utf8'));
  let entry=pkg.exports?.[subpath],star='';
  if(entry===undefined&&pkg.exports)for(const [key,value] of Object.entries(pkg.exports)){
   const [head,tail]=key.split('*');
   if(tail!==undefined&&subpath.startsWith(head)&&subpath.endsWith(tail)&&subpath.length>=key.length-1){entry=value;star=subpath.slice(head.length,subpath.length-tail.length);break}
  }
  if(entry===undefined&&subpath!=='.')throw new Error(`${specifier} is not exported`);
  // Without exports, as Node itself resolves it: main for a CommonJS package (its "module" build may use extensionless
  // imports Node cannot load), module or main for an ES module package.
  let target=typeof entry==='string'?entry:entry?.import??entry?.default??(pkg.type!=='module'&&!pkg.exports&&pkg.main?pkg.main:pkg.module??pkg.main);
  if(typeof target!=='string')target=target.default;
  return String(new URL(target.replace('*',star),manifest));
 }
 throw new Error(`cannot resolve ${specifier} from ${from}`);
}

const loaded=new Map();
function moduleUrl(file){
 const key=String(file);
 if(loaded.has(key))return loaded.get(key);
 let js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 js=js.replace(/^((?:import|export)\b[^'"\n;]*?\bfrom\s*|import\s*)(['"])([^'"]+)\2/gm,(_,lead,quote,specifier)=>{
  if(!specifier.startsWith('.'))return `${lead}${quote}${packageUrl(specifier,file)}${quote}`;
  const target=[specifier,specifier+'.ts'].map(s=>new URL(s,file)).find(u=>/\.ts$/.test(u.pathname)&&existsSync(u));
  if(!target)throw new Error(`cannot resolve ${specifier} from ${file}`);
  return `${lead}${quote}${moduleUrl(target)}${quote}`;
 });
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(key,url);
 return url;
}

// name of a module in ../src, e.g. 'files.ts'.
export const load=name=>import(moduleUrl(new URL(`../src/${name}`,import.meta.url)));
