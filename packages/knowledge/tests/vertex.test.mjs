// Vertex AI embeddings client (src/vertex.ts): off unless the platform switch is "true" and the settings are complete;
// only the EU multi-region endpoint and known models; service-account token (RS256 JWT, verified here with the public
// key) only to Google's token endpoint; one text per request with the documented body; errors mapped to codes without
// content. Fake fetch, generated throwaway key, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {vertexEmbeddingConfig,createVertexEmbedder,serviceAccountTokenSource}=await load('vertex.ts');
const {EmbeddingError}=await load('embeddings.ts');

const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const pkcs8=Buffer.from(await crypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
const pem=`-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const credentials=JSON.stringify({type:'service_account',client_email:'knowledge@example-project.iam.gserviceaccount.com',private_key:pem,
 token_uri:'https://attacker.example/token'});
const env={KNOWLEDGE_EMBEDDINGS_ENABLED:'true',KNOWLEDGE_VERTEX_PROJECT:'example-project',KNOWLEDGE_VERTEX_LOCATION:'eu',
 KNOWLEDGE_VERTEX_MODEL:'gemini-embedding-001',KNOWLEDGE_VERTEX_CREDENTIALS:credentials};
const vec=(n=3072,x=0.01)=>Array.from({length:n},()=>x);
const answer=(values=vec(),extra={})=>new Response(JSON.stringify({predictions:[{embeddings:{values,statistics:{token_count:9,truncated:false,...extra}}}]}),{status:200});

test('off unless switched on and complete; only the eu endpoint and known models; the key never shows in a refusal',()=>{
 assert.deepEqual(vertexEmbeddingConfig({}),{refused:'disabled'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_EMBEDDINGS_ENABLED:'1'}),{refused:'disabled'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_PROJECT:''}),{refused:'not_configured'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_CREDENTIALS:undefined}),{refused:'not_configured'});
 for(const location of ['europe-west3','europe-west1','us-central1','global','us'])
  assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_LOCATION:location}),{refused:'location_not_allowed'},location);
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_MODEL:'text-embedding-005'}),{refused:'model_not_allowed'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_MODEL:'toString'}),{refused:'model_not_allowed'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_PROJECT:'Bad/Project'}),{refused:'invalid_project'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_CREDENTIALS:'{not json'}),{refused:'invalid_credentials'});
 assert.deepEqual(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_CREDENTIALS:JSON.stringify({type:'authorized_user'})}),{refused:'invalid_credentials'});
 const ok=vertexEmbeddingConfig(env);
 assert.equal(ok.config.host,'aiplatform.eu.rep.googleapis.com');
 assert.equal(ok.config.dimensions,3072);
 assert.equal(ok.config.serviceAccount.clientEmail,'knowledge@example-project.iam.gserviceaccount.com');
 assert.doesNotMatch(JSON.stringify(vertexEmbeddingConfig({...env,KNOWLEDGE_VERTEX_MODEL:'x'})),/PRIVATE KEY/);
});

test('token: a signed JWT goes only to Google\'s token endpoint (not the token_uri of the key file); cached until expiry',async()=>{
 const calls=[];let clock=1_800_000_000_000;
 const fetch=async(url,init)=>{calls.push([url,init]);return new Response(JSON.stringify({access_token:'tok-'+calls.length,expires_in:3600}),{status:200})};
 const source=serviceAccountTokenSource(vertexEmbeddingConfig(env).config.serviceAccount,{fetch,now:()=>clock});
 assert.equal(await source(),'tok-1');
 assert.equal(await source(),'tok-1','cached');
 assert.equal(calls.length,1);
 const [url,init]=calls[0];
 assert.equal(url,'https://oauth2.googleapis.com/token');
 const form=new URLSearchParams(init.body);
 assert.equal(form.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
 const [h,p,s]=form.get('assertion').split('.');
 const dec=x=>JSON.parse(Buffer.from(x,'base64url').toString());
 assert.deepEqual(dec(h),{alg:'RS256',typ:'JWT'});
 assert.deepEqual(dec(p),{iss:'knowledge@example-project.iam.gserviceaccount.com',scope:'https://www.googleapis.com/auth/cloud-platform',
  aud:'https://oauth2.googleapis.com/token',iat:1_800_000_000,exp:1_800_003_600});
 assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',pair.publicKey,Buffer.from(s,'base64url'),new TextEncoder().encode(`${h}.${p}`)),'valid signature');
 clock+=3600*1000;
 assert.equal(await source(),'tok-2','renewed after expiry');
 source.invalidate();
 assert.equal(await source(),'tok-3','renewed after invalidate');
 const refused=serviceAccountTokenSource(vertexEmbeddingConfig(env).config.serviceAccount,{fetch:async()=>new Response('{"error":"invalid_grant"}',{status:400})});
 await assert.rejects(refused(),e=>e instanceof EmbeddingError&&e.code==='embedding_auth');
 const throttled=serviceAccountTokenSource(vertexEmbeddingConfig(env).config.serviceAccount,{
  fetch:async()=>new Response('{"error":"rate_limit"}',{status:429,headers:{'retry-after':'42'}})});
 await assert.rejects(throttled(),e=>e instanceof EmbeddingError&&e.code==='embedding_rate_limited'&&e.status===429&&e.retryAfterSeconds===42);
 const down=serviceAccountTokenSource(vertexEmbeddingConfig(env).config.serviceAccount,{fetch:async()=>{throw new TypeError('offline')}});
 await assert.rejects(down(),e=>e.code==='embedding_unavailable');
 const badKey=serviceAccountTokenSource({clientEmail:'x@y.iam.gserviceaccount.com',privateKeyPem:'-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'},{fetch});
 await assert.rejects(badKey(),e=>e.code==='embedding_auth');
});

test('embed: one text per request to the eu endpoint with the documented body; vectors and token counts in order',async()=>{
 const calls=[];
 const fetch=async(url,init)=>{calls.push([url,init]);return answer(vec(3072,calls.length/100))};
 const embedder=createVertexEmbedder(vertexEmbeddingConfig(env).config,{fetch,accessToken:async()=>'token-x'});
 assert.equal(embedder.model,'vertex:gemini-embedding-001');
 assert.equal(embedder.dimensions,3072);
 const result=await embedder.embed(['KUNDE_A kaufte Tomaten','Summe 17,60 EUR'],'document');
 assert.equal(calls.length,2);
 for(const [url,init] of calls){
  assert.equal(url,'https://aiplatform.eu.rep.googleapis.com/v1/projects/example-project/locations/eu/publishers/google/models/gemini-embedding-001:predict');
  assert.equal(init.method,'POST');
  assert.equal(init.headers.authorization,'Bearer token-x');
 }
 assert.deepEqual(JSON.parse(calls[0][1].body),{instances:[{content:'KUNDE_A kaufte Tomaten',task_type:'RETRIEVAL_DOCUMENT'}],parameters:{autoTruncate:false,outputDimensionality:3072}});
 assert.equal(result.vectors.length,2);
 assert.equal(result.vectors[1][0],0.02);
 assert.deepEqual(result.tokenCounts,[9,9]);
 await embedder.embed(['Wann kam die letzte Lieferung?'],'query');
 assert.equal(JSON.parse(calls[2][1].body).instances[0].task_type,'RETRIEVAL_QUERY');
});

test('embed errors: rate limit, auth (token dropped), temporary, refused, wrong shape, truncated; no content in errors',async()=>{
 const config=vertexEmbeddingConfig(env).config;
 const run=async(res,text='Geheimer Lieferant')=>{
  let invalidated=false;
  const accessToken=Object.assign(async()=>'t',{invalidate:()=>{invalidated=true}});
  const embedder=createVertexEmbedder(config,{fetch:async()=>{if(res instanceof Error)throw res;return res},accessToken});
  try{await embedder.embed([text],'document');return {ok:true}}catch(e){assert.doesNotMatch(String(e.message)+JSON.stringify(e),/Geheimer/);return {code:e.code,status:e.status,retry:e.retryAfterSeconds,invalidated}}
 };
 assert.deepEqual(await run(new Response('',{status:429,headers:{'retry-after':'17'}})),{code:'embedding_rate_limited',status:429,retry:17,invalidated:false});
 assert.deepEqual(await run(new Response('',{status:401})),{code:'embedding_auth',status:401,retry:undefined,invalidated:true});
 assert.equal((await run(new Response('',{status:403}))).code,'embedding_auth');
 assert.equal((await run(new Response('',{status:503}))).code,'embedding_unavailable');
 assert.equal((await run(new TypeError('network'))).code,'embedding_unavailable');
 assert.equal((await run(new Response('{"error":{"message":"too long"}}',{status:400}))).code,'embedding_rejected');
 assert.equal((await run(answer(vec(768)))).code,'embedding_invalid_response','wrong dimension');
 assert.equal((await run(answer([...vec(3071),'x']))).code,'embedding_invalid_response','not a number');
 assert.equal((await run(answer(vec(),{truncated:true}))).code,'embedding_invalid_response','truncated');
 assert.equal((await run(new Response('<html>',{status:200}))).code,'embedding_invalid_response');
 assert.equal((await run(answer(),'   ')).code,'embedding_rejected','blank text never sent');
});

test('embed errors carry the tokens of the calls that completed before them (paid, to be metered); no content',async()=>{
 const config=vertexEmbeddingConfig(env).config;
 const accessToken=async()=>'t';
 let n=0;
 const failThird=createVertexEmbedder(config,{fetch:async()=>++n<3?answer():new Response('',{status:429}),accessToken});
 const e=await failThird.embed(['Geheim eins','Geheim zwei','Geheim drei'],'document').catch(x=>x);
 assert.ok(e instanceof EmbeddingError);
 assert.deepEqual([e.code,e.status,e.billedTokens],['embedding_rate_limited',429,18]);
 assert.doesNotMatch(String(e.message)+JSON.stringify(e),/Geheim/);
 const first=await createVertexEmbedder(config,{fetch:async()=>new Response('',{status:503}),accessToken}).embed(['Geheim'],'document').catch(x=>x);
 assert.deepEqual([first.code,first.billedTokens],['embedding_unavailable',0]);
});
