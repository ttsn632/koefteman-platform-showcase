// The Usta-Testküche seed (supabase/seed/testkueche.mjs, docs/USTA_TESTKUECHE.md): it never runs against production
// (the project ref in the host or the pooler user), a remote database needs --staging-ref naming its own ref, and the
// refusal happens before psql is ever started; the SQL carries its own guard and only invented data. The SQL itself is
// checked against every migration in supabase/tests/usta_testkitchen/run.sh. No network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkDbUrl,PRODUCTION_REFS,projectRefs,seedSql,shiftToNow} from '../../../supabase/seed/testkueche.mjs';

const SEED=fileURLToPath(new URL('../../../supabase/seed/testkueche.mjs',import.meta.url));
const PROD=PRODUCTION_REFS[0];
const STAGING='abcdefghijklmnopqrst';
const tenant=JSON.parse(readFileSync(new URL('../evals/tenant/testkueche.json',import.meta.url),'utf8'));

test('production is refused in every form of the URL, also when named as staging',()=>{
 for(const url of [`postgresql://postgres:pw@db.${PROD}.supabase.co:5432/postgres`,
  `postgresql://postgres.${PROD}:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`,
  `postgres://postgres.${PROD}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require`,
  `postgresql://user:pw@localhost:5432/postgres?options=${PROD}`]){
  const r=checkDbUrl(url);
  assert.equal(r.ok,false,url);
  assert.match(r.reason,/Produktiv-Projekt/);
  assert.equal(checkDbUrl(url,{stagingRef:PROD}).ok,false);
  assert.equal(checkDbUrl(url,{stagingRef:STAGING}).ok,false);
 }
});

test('local databases pass; a remote one only as staging with its own ref',()=>{
 for(const host of ['localhost','127.0.0.1','[::1]','host.docker.internal'])assert.deepEqual(checkDbUrl(`postgresql://postgres:postgres@${host}:54322/postgres`),{ok:true,target:'local'});
 const pooled=`postgresql://postgres.${STAGING}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`;
 assert.deepEqual(projectRefs(new URL(pooled)),[STAGING]);
 assert.deepEqual(checkDbUrl(pooled,{stagingRef:STAGING}),{ok:true,target:'staging'});
 assert.deepEqual(checkDbUrl(`postgresql://postgres:pw@db.${STAGING}.supabase.co:5432/postgres`,{stagingRef:STAGING}),{ok:true,target:'staging'});
 assert.match(checkDbUrl(pooled).reason,/nur mit --staging-ref/);
 assert.match(checkDbUrl(pooled,{stagingRef:'zyxwvutsrqponmlkjihg'}).reason,/nicht zum genannten Staging-Projekt/);
 assert.match(checkDbUrl('postgresql://u:p@db.example.com/postgres',{stagingRef:STAGING}).reason,/nicht zum genannten Staging-Projekt/);
 assert.match(checkDbUrl(pooled,{stagingRef:'kurz'}).reason,/keine Supabase-Projekt-Ref/);
 assert.equal(checkDbUrl('kein url').ok,false);
 assert.equal(checkDbUrl('https://localhost/postgres').ok,false);
});

test('the loader refuses before psql runs (a fake psql on the PATH is never called)',()=>{
 const dir=mkdtempSync(join(tmpdir(),'tk-seed-'));
 try{
  const marker=join(dir,'psql-was-called');
  writeFileSync(join(dir,'psql'),`#!/bin/sh\ntouch '${marker}'\ncat >/dev/null\n`);
  chmodSync(join(dir,'psql'),0o755);
  const env={...process.env,PATH:`${dir}:${process.env.PATH}`};
  const prod=spawnSync(process.execPath,[SEED,'--db-url',`postgresql://postgres.${PROD}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`,'--staging-ref',PROD],{env,encoding:'utf8'});
  assert.equal(prod.status,1);
  assert.match(prod.stderr,/Abgebrochen: Die URL zeigt auf das Produktiv-Projekt/);
  assert.equal(existsSync(marker),false);
  const remote=spawnSync(process.execPath,[SEED,'--db-url',`postgresql://postgres.${STAGING}:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`],{env,encoding:'utf8'});
  assert.equal(remote.status,1);
  assert.equal(existsSync(marker),false);
  const local=spawnSync(process.execPath,[SEED,'--db-url','postgresql://postgres:postgres@127.0.0.1:54322/postgres'],{env,encoding:'utf8'});
  assert.equal(local.status,0,local.stderr);
  assert.equal(existsSync(marker),true,'a local database is loaded');
 }finally{rmSync(dir,{recursive:true,force:true})}
});

test('the SQL guards itself and holds only invented data',()=>{
 const sql=seedSql(tenant);
 assert.match(sql,/^-- Usta-Testküche/);
 assert.match(sql,/if exists \(select 1 from public\.tenants where id not in \('7e570000-0000-4000-8000-000000000001', '5ea90000-0000-4000-8000-000000000001'\)\)/);
 assert.ok(sql.indexOf('$guard$')<sql.indexOf('insert into'),'the guard runs first');
 assert.ok(!/k(ö|oe)fteman/i.test(sql),'no Köfteman data');
 for(const email of sql.match(/[\w.+-]+@[\w.-]+/g))assert.match(email,/@example\.com$/,email);
 for(const phone of sql.match(/\+49[\d ]+/g))assert.match(phone,/^\+49 30 0000 /,phone);
 assert.match(sql,/insert into public\.food_declarations\(tenant_id,product_id,allergens\)/);
 assert.ok(!sql.includes("'7e57d000-0000-4000-8000-000000000002',array["),'Hähnchen-Bowl keeps its allergens missing');
 assert.match(sql,/'testkueche-1006'/);
});

test('orders move so that the fixture\'s "now" is the present; --keep-dates keeps them',()=>{
 const now=new Date('2026-12-01T10:00:00Z');
 const shift=shiftToNow(tenant,now);
 assert.equal(shift,now.getTime()-new Date('2026-11-03T12:30:00+01:00').getTime());
 assert.match(seedSql(tenant,{shiftMs:shift}),new RegExp(`at time zone 'Europe/Berlin'\\) \\+ interval '${Math.round(shift/1000)} seconds'`));
 assert.match(seedSql(tenant),/interval '0 seconds'/);
});
