// Loads a TypeScript module of the admin app for a test: transpiles it and, recursively, the modules it imports
// (relative paths and the workspace packages below), each as a data: URL; npm packages resolve to their ESM entry in
// node_modules. No bundler, no network.
import {existsSync,readFileSync} from 'node:fs';
import ts from 'typescript';
import {packageUrl} from '../../../packages/documents/tests/load.mjs';

const WORKSPACE={'@koefteman/agents/':new URL('../../../packages/agents/',import.meta.url),
 '@koefteman/integrations/':new URL('../../../packages/integrations/',import.meta.url),
 '@koefteman/orders/':new URL('../../../packages/orders/',import.meta.url),
 '@koefteman/documents/':new URL('../../../packages/documents/',import.meta.url),
 '@koefteman/branding/':new URL('../../../packages/branding/',import.meta.url),
 '@koefteman/database/':new URL('../../../packages/database/',import.meta.url),
 '@koefteman/knowledge/':new URL('../../../packages/knowledge/',import.meta.url),
 '@koefteman/messages/':new URL('../../../packages/messages/',import.meta.url),
 '@koefteman/privacy/':new URL('../../../packages/privacy/',import.meta.url),
 '@koefteman/shop-ui/':new URL('../../../packages/shop-ui/',import.meta.url)};
const loaded=new Map();

function resolve(specifier,from){
 for(const [prefix,root] of Object.entries(WORKSPACE)){
  if(!specifier.startsWith(prefix))continue;
  const exports=JSON.parse(readFileSync(new URL('package.json',root),'utf8')).exports;
  const target=exports['./'+specifier.slice(prefix.length)];
  if(!target)throw new Error(`${specifier} is not exported`);
  return new URL(target,root);
 }
 if(!specifier.startsWith('.'))return {external:packageUrl(specifier,from)};
 for(const ext of ['','.ts','.tsx']){const url=new URL(specifier+ext,from);if(ext||/\.tsx?$/.test(specifier))if(existsSync(url))return url}
 throw new Error(`cannot resolve ${specifier} from ${from}`);
}

function moduleUrl(file){
 const key=String(file);
 if(loaded.has(key))return loaded.get(key);
 let js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 js=js.replace(/^((?:import|export)\b[^'"\n;]*?\bfrom\s*|import\s*)(['"])([^'"]+)\2/gm,(match,lead,quote,specifier)=>{const target=resolve(specifier,file);return `${lead}${quote}${target.external??moduleUrl(target)}${quote}`});
 const url='data:text/javascript;base64,'+Buffer.from(js).toString('base64');
 loaded.set(key,url);
 return url;
}

// path relative to apps/admin/tests, e.g. '../src/worker.ts'.
export const loadModule=path=>import(moduleUrl(new URL(path,import.meta.url)));
