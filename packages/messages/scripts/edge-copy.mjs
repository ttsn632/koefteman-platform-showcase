// The copy of this package for the Supabase Edge Functions (Deno): supabase/functions/_shared/messages/.
// The deploy bundles only what lies under supabase/functions, and Deno needs the ".ts" on relative imports, so the
// modules that render.ts and mail.ts import are copied there with ".ts" added to every relative import and nothing else
// changed. tests/edge-copy.test.mjs fails when the copy differs from the package.
// Run after changing packages/messages/src: node packages/messages/scripts/edge-copy.mjs
import {mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const SRC=new URL('../src/',import.meta.url);
export const EDGE=new URL('../../../supabase/functions/_shared/messages/',import.meta.url);
const ENTRIES=['render.ts','mail.ts'];
const IMPORT=/(\bfrom\s*)(['"])(\.{1,2}\/[^'"]+)\2/g;

// {relative path: content} of the copy, e.g. {'render.ts': '…', 'catalog/de.ts': '…'}.
export function edgeFiles(){
 const files={},queue=[...ENTRIES];
 while(queue.length){
  const name=queue.shift();
  if(name in files)continue;
  const source=readFileSync(new URL(name,SRC),'utf8');
  files[name]=`// Generated from packages/messages/src/${name} by packages/messages/scripts/edge-copy.mjs. Do not edit.\n`
   +source.replace(IMPORT,(_,lead,quote,specifier)=>{
    const target=new URL(specifier.endsWith('.ts')?specifier:specifier+'.ts',new URL(name,SRC));
    queue.push(fileURLToPath(target).slice(fileURLToPath(SRC).length));
    return `${lead}${quote}${specifier.endsWith('.ts')?specifier:specifier+'.ts'}${quote}`;
   });
 }
 return files;
}

// Every file now in the copy directory, as relative paths.
export function edgeFilesOnDisk(dir=EDGE,prefix=''){
 let out=[];
 try{
  for(const e of readdirSync(dir,{withFileTypes:true}))
   out=e.isDirectory()?[...out,...edgeFilesOnDisk(new URL(e.name+'/',dir),prefix+e.name+'/')]:[...out,prefix+e.name];
 }catch(e){if(e.code!=='ENOENT')throw e}
 return out.sort();
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 rmSync(EDGE,{recursive:true,force:true});
 for(const [name,content] of Object.entries(edgeFiles())){
  const file=new URL(name,EDGE);
  mkdirSync(new URL('./',file),{recursive:true});
  writeFileSync(file,content);
 }
 console.log(`wrote ${Object.keys(edgeFiles()).length} files to ${fileURLToPath(EDGE)}`);
}
