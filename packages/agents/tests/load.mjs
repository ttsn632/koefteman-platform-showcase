// Loads a TypeScript module of this package for a test: transpiles it and, recursively, the relative modules it
// imports and the modules of the workspace packages below (by each package's exports), each as a data: URL; npm
// packages resolve to their ESM entry in node_modules. No bundler, no network.
import {existsSync,readFileSync} from 'node:fs';
import ts from 'typescript';
import {packageUrl} from '../../documents/tests/load.mjs';

const WORKSPACE={'@koefteman/privacy':new URL('../../privacy/',import.meta.url),'@koefteman/knowledge':new URL('../../knowledge/',import.meta.url)};
const loaded=new Map();
const workspacePackage=specifier=>Object.keys(WORKSPACE).find(name=>specifier===name||specifier.startsWith(name+'/'));
function workspace(specifier){
 const name=workspacePackage(specifier),root=WORKSPACE[name];
 const target=JSON.parse(readFileSync(new URL('package.json',root),'utf8')).exports['.'+specifier.slice(name.length)];
 if(!target)throw new Error(`${specifier} is not exported`);
 return new URL(target,root);
}
function moduleUrl(file){
 const key=String(file);
 if(loaded.has(key))return loaded.get(key);
 let js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 js=js.replace(/^((?:import|export)\b[^'"\n;]*?\bfrom\s*|import\s*)(['"])([^'"]+)\2/gm,(_,lead,quote,specifier)=>{
  if(workspacePackage(specifier))return `${lead}${quote}${moduleUrl(workspace(specifier))}${quote}`;
  if(!specifier.startsWith('.'))return `${lead}${quote}${packageUrl(specifier,file)}${quote}`;
  const target=[specifier,specifier+'.ts'].map(s=>new URL(s,file)).find(u=>/\.ts$/.test(u.pathname)&&existsSync(u));
  if(!target)throw new Error(`cannot resolve ${specifier} from ${file}`);
  return `${lead}${quote}${moduleUrl(target)}${quote}`;
 });
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(key,url);
 return url;
}

// name of a module in ../src, e.g. 'kitchen.ts'.
export const load=name=>import(moduleUrl(new URL(`../src/${name}`,import.meta.url)));
