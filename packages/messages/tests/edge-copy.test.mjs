// The Deno copy for the Edge Functions (supabase/functions/_shared/messages, scripts/edge-copy.mjs) equals the package:
// a changed src file without a fresh copy fails here. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EDGE,edgeFiles,edgeFilesOnDisk} from '../scripts/edge-copy.mjs';

const fix='run: node packages/messages/scripts/edge-copy.mjs';

test('the Edge copy holds exactly the package modules that render.ts and mail.ts need, unchanged but for the .ts imports',()=>{
 const want=edgeFiles();
 assert.deepEqual(edgeFilesOnDisk(),Object.keys(want).sort(),`files differ, ${fix}`);
 for(const [name,content] of Object.entries(want))assert.equal(readFileSync(new URL(name,EDGE),'utf8'),content,`${name} differs, ${fix}`);
});

test('the copy is Deno-ready: every import is relative with .ts, none is remote or a package',()=>{
 for(const [name,content] of Object.entries(edgeFiles())){
  for(const [,specifier] of content.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g))assert.match(specifier,/^\.{1,2}\/.+\.ts$/,`${name}: ${specifier}`);
  assert.doesNotMatch(content,/\bimport\s*\(/,`${name}: dynamic import`);
 }
 assert.ok('catalog/de.ts' in edgeFiles()&&!('check.ts' in edgeFiles()));
});
