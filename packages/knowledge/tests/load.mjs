// Loads a TypeScript module of this package for a test: transpiles it and, recursively, the relative modules it
// imports and the @koefteman/privacy modules (by the package's exports), each as a data: URL. No bundler, no network.
import {existsSync,readFileSync} from 'node:fs';
import ts from 'typescript';

const PRIVACY=new URL('../../privacy/',import.meta.url);
const loaded=new Map();
function workspace(specifier){
 const target=JSON.parse(readFileSync(new URL('package.json',PRIVACY),'utf8')).exports['.'+specifier.slice('@koefteman/privacy'.length)];
 if(!target)throw new Error(`${specifier} is not exported`);
 return new URL(target,PRIVACY);
}
function moduleUrl(file){
 const key=String(file);
 if(loaded.has(key))return loaded.get(key);
 let js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 js=js.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+|@koefteman\/privacy(?:\/[^'"]+)?)\2/g,(_,lead,quote,specifier)=>{
  if(specifier.startsWith('@koefteman/'))return `${lead}${quote}${moduleUrl(workspace(specifier))}${quote}`;
  const target=[specifier,specifier+'.ts'].map(s=>new URL(s,file)).find(u=>/\.ts$/.test(u.pathname)&&existsSync(u));
  if(!target)throw new Error(`cannot resolve ${specifier} from ${file}`);
  return `${lead}${quote}${moduleUrl(target)}${quote}`;
 });
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(key,url);
 return url;
}

// name of a module in ../src, e.g. 'hellocash.ts'.
export const load=name=>import(moduleUrl(new URL(`../src/${name}`,import.meta.url)));
