import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from 'jose';
import {handler,SiteSettings} from '../cloud/worker.mjs';
import {isAdmin} from '../cloud/access.mjs';
import {banks,initial,publicSettings,sourceBase,sources,testllmModes,validateSettings,withoutLegacyEvalScope} from '../cloud/catalog.mjs';
import {parseBankMarkdown} from '../cloud/bank-markdown.mjs';
import {parseBenchmark} from '../cloud/benchmark.mjs';
import {destination,outbound,scrub} from '../cloud/browser/privacy.js';
import {sample} from '../cloud/browser/model.js';
import {execute,planChecks} from '../cloud/browser/diagnostics.js';
import {draw,questionPrompt,sampling} from '../cloud/browser/sampling.js';
import {estimateUsage,modelCost} from '../cloud/browser/usage.js';
import {modelPrice} from '../cloud/browser/pricing.js';
import priceList from '../cloud/data/model-prices.json' with {type:'json'};

const admin='https://admin.example.test', site='https://lens.example.test';
const env={ADMIN_HOST:'admin.example.test',ADMIN_EMAILS:'Owner@Example.test',ACCESS_TEAM_DOMAIN:'fixture.cloudflareaccess.com',ACCESS_AUD:'admin-audience'};
const issuer='https://'+env.ACCESS_TEAM_DOMAIN;
test('published benchmark IDs are stable and a malformed upstream answer fails the build',()=>{
  const row={question:'What is 2+2?',answer:'2+2 = 4\n#### 4'};
  assert.deepEqual(parseBenchmark('gsm8k','jsonl',JSON.stringify(row)),
    [{id:'gsm8k-0000',text:row.question,answer:'4'}]);
  assert.deepEqual(parseBenchmark('mgsm-zh','tsv','2+2=?\t4\n'),
    [{id:'mgsm-zh-0000',text:'2+2=?',answer:'4'}]);
  assert.throws(()=>parseBenchmark('gsm8k','jsonl',JSON.stringify({...row,answer:'no final answer'})));
  for (const tsv of ['', 'Q\t', 'Q\tA\textra']) assert.throws(()=>parseBenchmark('mgsm-zh','tsv',tsv));
});
test('usage follows the sampled questions, cache pairs and independently billed provider submissions',()=>{
  const stage=(id,options={})=>estimateUsage({stages:[id],rounds:1,...options});
  const questions=draw([['custom',{title:'custom',items:[{text:'Q'}, {text:' Q '}, {text:'Another'}]}]],200,42);
  assert.equal(questions.length,2);
  const bank=stage('reasoning',{questions});
  assert.equal(bank.output[1],2*sampling.maxTokens);
  assert.ok(stage('reasoning',{questions:[{text:'长'.repeat(4000)}]}).input[0]>bank.input[1]);
  const cache=stage('cache'), twice=stage('cache',{rounds:2});
  assert.equal(cache.output[1],6*sampling.cacheMax);
  assert.deepEqual(twice.input,cache.input.map(n=>2*n));
  assert.equal(twice.credits,0);
  const paid=stage('cctest',{rounds:12});
  assert.equal(paid.credits,1);
  assert.equal(paid.creditCostCny,.01);
  const mixed=estimateUsage({stages:['cctest','cache'],rounds:2});
  assert.equal(mixed.credits,1);
  assert.deepEqual(mixed.total,twice.total.map((n,i)=>n+paid.total[i]));
  assert.deepEqual(modelCost(paid,2,10),[0.0054,0.016]);
  assert.deepEqual(modelCost(paid,0,0),[0,0]);
  assert.equal(modelCost(paid,2,NaN),null);
  const empty=estimateUsage({stages:[]});
  for (const field of ['input','output','total']) assert.deepEqual(empty[field],[0,0]);
  assert.deepEqual(modelCost(empty,NaN,NaN),[0,0]);
  assert.equal(stage('cache',{rounds:NaN}).total,null);
  assert.equal(stage('reasoning',{questions:[]}).total,null);
});
test('TestLLM sums the input, output and cost of each selected job exactly once',()=>{
  const estimate=modes=>estimateUsage({stages:['testllm'],testllmModes:modes});
  const modes=Object.keys(testllmModes);
  const standard=estimate(['standard']);
  assert.deepEqual(estimate(),standard);
  assert.deepEqual(standard.input,[256,3200]);
  assert.deepEqual(standard.output,[96,2560]);
  const singles=modes.map(mode=>estimate([mode]));
  for (const usage of singles) {
    for (const field of ['input','output']) assert.ok(usage[field][0]>0 && usage[field][1]>=usage[field][0]);
    assert.equal(usage.credits,0);
  }
  const all=estimate([...modes,'iq','standard']);
  assert.deepEqual(all.rows[0].parts.map(part=>part.id),modes);
  assert.match(all.rows[0].note,/共提交 5 个任务/);
  const paid=estimateUsage({stages:['cctest']});
  const mixed=estimateUsage({stages:['testllm','cctest'],testllmModes:modes});
  assert.equal(mixed.credits,1);
  for (const field of ['input','output','total']) {
    assert.deepEqual(all[field],[0,1].map(i=>singles.reduce((n,usage)=>n+usage[field][i],0)));
    assert.deepEqual(mixed[field],all[field].map((n,i)=>n+paid[field][i]));
  }
  const price=modelPrice('gpt-4o','chat');
  assert.deepEqual(modelCost(mixed,price.input,price.output),[0,1].map(i=>
    (mixed.input[i]*price.input+mixed.output[i]*price.output)/1_000_000));
  for (const invalid of [[],['unknown-mode']]) {
    const usage=estimate(invalid);
    assert.equal(usage.total,null);
    assert.equal(modelCost(usage,2,8),null);
    assert.match(usage.rows[0].note,/选择/);
  }
});
test('automatic pricing uses the matched catalog entry, free routes and labeled protocol fallbacks',()=>{
  const quote=(provider,id,basis='matched')=>{
    const [input,output]=priceList.rates[provider][id];
    return {provider,id,input,output,basis};
  };
  const direct=quote('openai','gpt-4o');
  for (const id of [' GPT-4O ','openai/gpt-4o']) assert.deepEqual(modelPrice(id,'chat'),direct);
  assert.deepEqual(modelPrice('anthropic/claude-sonnet-4.6','messages'),quote('anthropic','claude-sonnet-4-6'));
  const router=quote('openrouter','openai/gpt-4o');
  assert.deepEqual(modelPrice('openai/gpt-4o','chat','https://openrouter.ai/api/v1'),router);
  assert.deepEqual(modelPrice('openrouter/openai/gpt-4o','chat'),router);
  const freeId=Object.keys(priceList.rates.openrouter).find(id=>id.endsWith(':free') &&
    priceList.rates.openrouter[id].every(rate=>rate===0));
  const free=modelPrice(freeId,'chat','https://openrouter.ai/api/v1');
  assert.deepEqual(free,quote('openrouter',freeId));
  assert.deepEqual(modelCost(estimateUsage({stages:['testllm']}),free.input,free.output),[0,0]);
  assert.deepEqual(modelPrice('','chat'),quote('openai','gpt-4.1','empty'));
  assert.deepEqual(modelPrice('custom-alias','responses'),quote('openai','gpt-4.1','unknown'));
  assert.deepEqual(modelPrice('custom-alias','messages'),quote('anthropic','claude-sonnet-4-6','unknown'));
});
test('retired EvalScope cannot plan a task or submit a stored snapshot',async t=>{
  const send=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request');});
  assert.ok(!initial.checks.includes('evalscope'));
  assert.throws(()=>planChecks(['evalscope'],{},'chat'),/停用/);
  const spec={profile:{},stages:['evalscope'],sources:[{id:'evalscope',kind:'evalscope',url:'https://old.test'}]};
  const result=await execute({spec,results:{}},{key:'fixture',permissions:{},signal:new AbortController().signal,progress:()=>{}});
  assert.equal(result.state,'failed');
  assert.match(result.results.evalscope.error,/停用/);
  assert.equal(send.mock.callCount(),0);
});
const keys=await generateKeyPair('RS256');
const jwks=createLocalJWKSet({keys:[{...await exportJWK(keys.publicKey),kid:'fixture'}]});
async function sign(claims={},key=keys.privateKey) {
  const now=Math.floor(Date.now()/1000);
  return new SignJWT({iss:issuer,aud:env.ACCESS_AUD,sub:'test-subject',iat:now,exp:now+180,email:'owner@example.test',...claims})
    .setProtectedHeader({alg:'RS256',kid:'fixture'}).sign(key);
}
const jwt=await sign();
const jwtHeaders=token=>({'Cf-Access-Jwt-Assertion':token});
function service(stored,variables={}) {
  const files=[];
  const memory=new Map(stored?[['site',stored]]:[]);
  const storage={get:k=>memory.get(k),put:(k,v)=>memory.set(k,v),transaction:fn=>fn(storage)};
  const config=new SiteSettings({storage});
  const bindings={...env,...variables,SETTINGS:{idFromName:x=>x,get:()=>({fetch:(url,options)=>config.fetch(new Request(url,options))})},
    ASSETS:{fetch:request=>{files.push(request);return new Response(new URL(request.url).pathname);}}};
  const app=handler((req,settings)=>isAdmin(req,settings,()=>jwks));
  const send=(url,options)=>app.fetch(new Request(url,options),bindings);
  const save=(value,headers={})=>send(admin+'/admin/api/settings',{method:'PUT',
    headers:{...jwtHeaders(jwt),Origin:admin,'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
  return {send,save,files};
}
test('Access requires a signed application token for this issuer, audience, host and operator',async()=>{
  const verify=(token,url=admin,vars=env)=>isAdmin(new Request(url+'/admin',{headers:jwtHeaders(token)}),vars,()=>jwks);
  assert.equal(await verify(jwt),true);
  for (const claims of [{email:'visitor@example.test'},{iss:'https://other.cloudflareaccess.com'},{aud:'other-aud'},
    {exp:1},{nbf:Math.floor(Date.now()/1000)+999}]) assert.equal(await verify(await sign(claims)),false);
  const other=await generateKeyPair('RS256');
  assert.equal(await verify(await sign({},other.privateKey)),false);
  for (const token of ['','invalid']) assert.equal(await verify(token),false);
  for (const host of [site,'https://alias.workers.dev']) assert.equal(await verify(jwt,host),false);
  for (const key of Object.keys(env)) assert.equal(await verify(jwt,admin,{...env,[key]:''}),false);
});
test('admin HTML, scripts and APIs require Access before any storage or asset read',async()=>{
  const {send,files}=service();
  for (const path of ['/admin','/admin/','/admin/index.html','/admin/app.js','/admin/api/settings']) {
    const response=await send(admin+path,{headers:{'Cf-Access-Authenticated-User-Email':'owner@example.test'}});
    assert.equal(response.status,403);
    assert.equal((await send(site+path,{headers:jwtHeaders(jwt)})).status,403);
  }
  for (const path of ['/index.html','/admin%2Fapp.js','/admin.html','/api/workspace','/.modellens/workspace.sqlite3',
    '/demo/.state/demo.sqlite3','/.resource-cache/current.json','/resources/seed.json','/app.js'])
    assert.equal((await send(site+path)).status,404);
  assert.equal((await send(site+'/api/runs',{method:'POST',body:'fixture'})).status,405);
  assert.equal((await send(admin+'/public.js')).status,404);
  assert.equal(files.length,0);
  const res=await send(admin+'/admin',{headers:jwtHeaders(jwt)});
  assert.equal(await res.text(),'/admin/index.html');
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(files[0].headers.has('Cf-Access-Jwt-Assertion'),false);
  assert.equal((await send(site+'/')).status,200);
  assert.equal((await send(site+'/site.css',{method:'HEAD'})).body,null);
});
test('shared public and admin host keeps the root public and the admin API protected',async()=>{
  const vars={...env,PUBLIC_HOST:env.ADMIN_HOST,ASSETS:{fetch:req=>new Response(new URL(req.url).pathname)}};
  assert.equal(await (await handler().fetch(new Request(admin+'/'),vars)).text(),'/index.html');
  assert.equal((await handler().fetch(new Request(admin+'/admin/api/settings'),vars)).status,403);
});
test('only a same-origin administrator can publish, withdraw or change versioned settings',async()=>{
  const {send,save}=service();
  const url=site+'/api/catalog', raw=admin+'/admin/api/settings';
  const custom={title:'私有草稿',items:[{id:'q01',text:'多行测试题干\n'.repeat(1200).trimEnd(),answer:'A'}]};
  const draft={...initial,custom};
  assert.equal((await save(draft,{Origin:site})).status,403);
  assert.equal((await save(draft,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await save({...draft,apiKey:'fixture'})).status,400);
  assert.equal((await save({...draft,custom:{...custom,items:[...custom.items,...custom.items]}})).status,400);
  const oversized={...custom,items:[{...custom.items[0],text:'长'.repeat(22000)}]};
  assert.equal((await save({...draft,custom:oversized})).status,400);
  assert.equal((await save(draft)).status,200);
  assert.equal((await (await send(url)).json()).custom,null);
  assert.equal((await (await send(raw,{headers:jwtHeaders(jwt)})).json()).custom.title,custom.title);
  assert.equal((await save(draft)).status,409);
  await save({...draft,revision:1,published:true,banks:['gsm8k']});
  assert.deepEqual((await (await send(url)).json()).custom,custom);
  assert.equal((await send(site+'/data/mgsm-zh.json')).status,404);
  await save({...draft,revision:2,published:false});
  assert.equal((await (await send(url)).json()).custom,null);
});
test('provider publication defaults, legacy migration and explicit opt-outs survive reloads',async()=>{
  const catalog=async app=>(await app.send(site+'/api/catalog')).json();
  const fresh=await catalog(service());
  assert.ok(fresh.checks.includes('testllm') && !fresh.checks.includes('cctest'));
  for (const checks of [[],['cctest','cache']]) {
    const old={...initial,revision:5,checks};
    const app=service(old);
    const upgraded=await catalog(app);
    assert.deepEqual(upgraded.checks,[...checks,'testllm']);
    assert.equal(upgraded.revision,6);
    assert.deepEqual(await catalog(app),upgraded);
    assert.equal((await app.save(old)).status,409);
    const restored={...old,revision:6};
    assert.equal((await app.save(restored)).status,200);
    assert.deepEqual((await catalog(app)).checks,checks);
    const saved=await (await app.send(admin+'/admin/api/settings',{headers:jwtHeaders(jwt)})).json();
    assert.deepEqual(validateSettings(saved).checks,checks);
  }
});
test('existing catalogs gain only the two newly published banks once and honor subsequent opt-outs',async()=>{
  const custom={title:'站点草稿',items:[{id:'q1',text:'draft',answer:'key'}]};
  for (const version of [undefined,2]) {
    const before={...initial,catalogVersion:version,revision:7,checks:['reasoning'],banks:['mgsm-zh'],custom};
    const app=service(before);
    const catalog=async()=>(await app.send(site+'/api/catalog')).json();
    const read=async()=>(await app.send(admin+'/admin/api/settings',{headers:jwtHeaders(jwt)})).json();
    assert.deepEqual((await catalog()).banks,['mgsm-zh','reasoning-18','starter']);
    const migrated=await read();
    assert.equal(migrated.revision,8);
    assert.deepEqual(migrated.custom,custom);
    assert.equal((await catalog()).custom,null);
    for (const id of ['reasoning-18','starter']) assert.equal((await app.send(site+'/data/'+id+'.json')).status,200);
    assert.equal((await app.save({...migrated,banks:['starter']})).status,200);
    assert.deepEqual((await catalog()).banks,['starter']);
    assert.equal((await read()).revision,9);
    assert.equal((await app.send(site+'/data/reasoning-18.json')).status,404);
    assert.equal((await app.send(site+'/data/starter.json')).status,200);
    assert.equal((await app.send(site+'/data/unpublished.json')).status,404);
  }
});
test('old Fingerpoint-only settings and backups merge into Dubias and respect subsequent opt-outs',async()=>{
  for (const checks of [['fingerprint','fingerpoint'],['fingerpoint'],['fingerprint','modeltrace'],['modeltrace'],[]]) {
    const app=service({...initial,revision:4,catalogVersion:6,checks});
    const catalog=async()=>(await app.send(site+'/api/catalog')).json();
    const config=await catalog();
    const expected=[...new Set(checks.map(id=>id==='fingerpoint'?'fingerprint':id))];
    assert.deepEqual(config.checks,expected);
    assert.deepEqual(validateSettings(withoutLegacyEvalScope({...initial,checks})).checks,expected);
    assert.deepEqual(await catalog(),config);
    assert.equal((await app.save({...initial,revision:config.revision,checks:['fingerpoint']})).status,200);
    assert.deepEqual((await catalog()).checks,['fingerprint']);
    assert.equal((await app.save({...initial,revision:config.revision+1,checks:[]})).status,200);
    assert.deepEqual((await catalog()).checks,[]);
  }
});
test('both maintained banks submit only the drawn prompts and grade answers by bank and item',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:site}});
  t.after(()=>{if (previous) Object.defineProperty(globalThis,'location',previous); else delete globalThis.location;});
  const packs=[];
  const embedded=parseBankMarkdown('# Example\n\n## [q01]\n\nTranscript:\nAnswer: 7\nWhat was said?\n\n答案：7');
  assert.equal(embedded.items[0].text,'Transcript:\nAnswer: 7\nWhat was said?');
  for (const id of ['reasoning-18','starter']) {
    const text=await readFile(new URL('../'+banks[id].file,import.meta.url),'utf8');
    packs.push([id,parseBankMarkdown(text)]);
  }
  const questions=draw(packs,24,42);
  assert.deepEqual(questions.map(q=>q.id).sort(),packs.flatMap(([,pack])=>pack.items.map(q=>q.id)).sort());
  assert.deepEqual(questions,draw(packs,24,42));
  const byPrompt=new Map(questions.map(q=>[questionPrompt(q.text),q]));
  let submissions=0;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const prompt=JSON.parse(opts.body).messages[0].content;
    const q=byPrompt.get(prompt);
    assert.ok(q);
    submissions++;
    const outputs={q12:'2.75',q13:'NO, UNKNOWN, YES',s04:'6/16',s05:'5, 3, 8'};
    return Response.json({choices:[{message:{content:'['+q.id+'] FINAL: '+(outputs[q.id] ?? q.answer)}}]});
  });
  const run={spec:{stages:['reasoning'],questions,profile:{url:'https://model.test',protocol:'chat',model:'fixture'}},results:{}};
  const completed=await execute(run,{permissions:{},signal:new AbortController().signal,progress:()=>{}});
  const reasoning=completed.results.reasoning;
  assert.equal(submissions,24);
  assert.equal(reasoning.targetSummary.correct,23);
  assert.deepEqual(reasoning.rows.filter(r=>r.target.grade.status==='wrong').map(r=>[r.bankKey,r.id]),[['starter','s05']]);
});
test('direct transport binds the recipient, strips secrets from reports and disallows redirects',async t=>{
  assert.equal(destination('https://model.test','chat',site),'https://model.test/v1/chat/completions');
  for (const base of [site,'http://model.test','https://key@model.test','https://model.test/v1?api_key=x','https://model.test/v1#x'])
    assert.throws(()=>destination(base,'chat',site));
  assert.throws(()=>outbound(site+'/api/runs',{},site));
  let sent;
  t.mock.method(globalThis,'fetch',async(url,options)=>{sent={url,options};return new Response('{}');});
  await outbound('https://model.test/v1/responses',{headers:{Authorization:'Bearer test-model'}},site);
  assert.equal(sent.options.credentials,'omit');
  assert.equal(sent.options.redirect,'error');
  assert.equal(sent.options.referrerPolicy,'no-referrer');
  const raw={'test-model':{'api_key':'other-token',content:'test-model',headers:{secret:'value'}},reply:'Bearer arbitrary-fixture'};
  const safe=JSON.stringify(scrub(raw,['test-model']));
  for (const key of ['test-model','other-token','arbitrary-fixture','value']) assert.ok(!safe.includes(key));
});
test('browser sources have no key recipient, even after upgrading old settings or backups',async()=>{
  const variables={MODELTRACE_BASE_URL:'https://retired.test',EVALSCOPE_BASE_URL:'https://old.test'};
  for (const ids of [['modeltrace','cache'],['cache'],[]]) {
    const backup={...initial,checks:[...ids,'evalscope'],revision:5,endpoints:{modeltrace:'https://retired.test',evalscope:'https://old.test'}};
    const restored=validateSettings(withoutLegacyEvalScope(backup));
    assert.deepEqual(restored.checks,ids);
    assert.deepEqual(restored.endpoints,{});
    const app=service({...backup,catalogVersion:4},variables);
    const saved=await (await app.send(admin+'/admin/api/settings',{headers:jwtHeaders(jwt)})).json();
    assert.deepEqual(saved,{...restored,revision:6});
    assert.deepEqual(await (await app.send(site+'/api/catalog')).json(),publicSettings(saved));
    assert.equal((await app.save({...saved,endpoints:backup.endpoints})).status,400);
    assert.equal(sourceBase('modeltrace',variables.MODELTRACE_BASE_URL,site),'');
  }
  const preview='http://127.0.0.1:8787', local='http://127.0.0.1:1234';
  assert.throws(()=>destination(local,'chat',site,true));
  assert.throws(()=>outbound(local+'/api/test/auto',{method:'POST'},preview));
  assert.equal(destination(local,'responses',preview,true),local+'/v1/responses');
  assert.throws(()=>destination(preview,'chat',preview,true));
  assert.doesNotMatch((await service().send(site+'/')).headers.get('content-security-policy'),/127\.0\.0\.1/);
});
test('Responses, Messages and CCTest use their own protocol and credential recipients',async t=>{
  const location=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:site}});
  t.after(()=>{if (location) Object.defineProperty(globalThis,'location',location); else delete globalThis.location;});
  const seen=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const body=opts.body?JSON.parse(opts.body):undefined;
    seen.push({url,headers:opts.headers,body});
    if (url.endsWith('/messages')) return Response.json({content:[{type:'text',text:'ok'}],usage:{
      input_tokens:2,cache_read_input_tokens:6,cache_creation_input_tokens:3}});
    if (url.endsWith('/responses')) return Response.json({output_text:'ok',usage:{input_tokens:4,input_tokens_details:{cached_tokens:0}}});
    return Response.json(opts.method==='POST'?{taskId:'fixture-task'}:{status:'completed',verdictKey:'official'});
  });
  const profile={model:'fixture',url:'https://models.example.test',protocol:'messages'};
  const signal=new AbortController().signal;
  const msg=await sample(profile,'model-fixture','',signal,{prefix:'head',suffix:'tail'});
  assert.equal(msg.inputTokens,11);
  assert.equal(seen[0].headers['x-api-key'],'model-fixture');
  assert.equal(seen[0].body.messages[0].content[0].cache_control.type,'ephemeral');
  const response=await sample({...profile,protocol:'responses'},'model-fixture','test',signal);
  assert.equal(response.cachedTokens,0);
  assert.equal(seen[1].headers.Authorization,'Bearer model-fixture');
  assert.equal(seen[1].body.input,'test');
  const make=()=>({spec:{profile,stages:['cctest'],sources:[{id:'cctest',url:sources.cctest.origin}]},results:{}});
  const executeWith=permissions=>execute(make(),{key:'model-fixture',permissions,signal,progress:()=>{}});
  assert.equal((await executeWith({})).results.cctest.state,'failed');
  assert.equal(seen.length,2);
  const run=await executeWith({cctest:{submit:true,forward:true,token:'platform-fixture',endpoint:sources.cctest.origin+sources.cctest.path}});
  assert.equal(seen[2].headers.Authorization,'Bearer platform-fixture');
  assert.equal(seen[2].body.apiKey,'model-fixture');
  assert.equal(seen[3].body,undefined);
  assert.equal(run.results.cctest.verdict,'official');
  assert.ok(!JSON.stringify(run).includes('model-fixture'));
});
test('a retired ModelTrace endpoint never receives a key, including on snapshot failure',async t=>{
  const spec={profile:{url:'https://model.test',model:'fixture',protocol:'responses'},
    stages:['modeltrace'],sources:[{id:'modeltrace',kind:'modeltrace',url:'https://retired.test'}]};
  const plan=planChecks(['modeltrace'],{modeltrace:'https://retired.test'},'responses',[]);
  assert.deepEqual(plan.sources,[{id:'modeltrace',kind:'modeltrace',name:'ModelTrace',execution:'browser'}]);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{calls.push([url,opts]);return new Response('',{status:404});});
  const result=await execute({spec,results:{}},{key:'fixture-key',permissions:{},signal:new AbortController().signal,progress:()=>{}});
  assert.equal(result.state,'failed');
  assert.deepEqual(calls.map(([url])=>url),['/modeltrace/version.json']);
  assert.equal(calls[0][1].credentials,'omit');
  assert.equal(calls[0][1].headers,undefined);
});

test('TestLLM submits once, consumes SSE and reads the same job without forwarding credentials again',async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:site}});
  t.after(()=>{if (saved) Object.defineProperty(globalThis,'location',saved); else delete globalThis.location;});
  const key='fixture-private-model', token='unused-platform-token', base=sources.testllm.origin, endpoint=base+sources.testllm.path;
  const calls=[], progress=[];
  let stream='done', job='fixture-7', reportMode;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options});
    if (url===endpoint) return Response.json({job_id:job});
    if (url===base+'/api/jobs/fixture-7/events') {
      if (stream==='disconnect') return new Response(null,{status:503});
      const bytes=new TextEncoder().encode(': keepalive\r\n\r\ndata: {"progress":33,\r\ndata: "message":"进度"}\r\n\r\ndata: '+
        JSON.stringify({step:stream,message:'fixture error '+key})+'\n\n');
      const chunks=new ReadableStream({start(c) {
        for (let offset=0;offset<bytes.length;offset+=3) c.enqueue(bytes.slice(offset,offset+3));
        c.close();
      }});
      return new Response(chunks,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
    }
    assert.equal(url,base+'/api/reports/fixture-7');
    return Response.json({mode:reportMode,verdict:'passed',score:90,engines:{origin:{backend:'anthropic'},cache:{total:0},iq:{level:'good'},think:{}},
      echo:key,api_key:'unknown-server-secret'});
  });
  const consent={submit:true,forward:true,endpoint,token};
  const run=(protocol,mode,permissions={testllm:consent},modelKey=key)=>execute({
    spec:{profile:{protocol,model:'fixture',url:'https://models.test/gateway/v1/'+(protocol==='messages'?'messages':'chat/completions')},
      testllm:{mode},stages:['testllm'],sources:[{id:'testllm',url:base}]},results:{}
  },{key:modelKey,permissions,signal:new AbortController().signal,progress:(id,n,percent)=>progress.push(percent)});
  for (const [protocol,mode] of [['chat','standard'],['messages','source'],['chat','iq'],['chat','cache'],['messages','think']]) {
    calls.length=0; progress.length=0; reportMode=mode;
    const result=await run(protocol,mode), out=result.results.testllm;
    assert.equal(out.state,mode==='cache'?'partial':'done');
    assert.equal(out.url,base+'/r/fixture-7');
    assert.deepEqual(calls.map(c=>[c.url,c.options.method]),[[endpoint,'POST'],[base+'/api/jobs/fixture-7/events','GET'],[base+'/api/reports/fixture-7','GET']]);
    assert.deepEqual(JSON.parse(calls[0].options.body),{protocol:protocol==='chat'?'gpt':'claude',base_url:'https://models.test/gateway/v1',api_key:key,model:'fixture',mode});
    assert.ok(progress.includes(33));
    for (const {options} of calls) {
      assert.equal(options.credentials,'omit'); assert.equal(options.redirect,'error');
      assert.ok(!JSON.stringify(options.headers).includes(token));
      if (options.method==='GET') assert.ok(!JSON.stringify(options).includes(key));
    }
    for (const secret of [key,token,'unknown-server-secret']) assert.ok(!JSON.stringify(result).includes(secret));
  }
  calls.length=0;
  for (const args of [['responses','standard'],['chat','source'],['messages','deep'],['chat','standard',{}],
    ['chat','standard',{testllm:{...consent,endpoint:base+'/other'}}],['chat','standard',undefined,'']])
    assert.equal((await run(...args)).state,'failed');
  assert.equal(calls.length,0);
  reportMode='standard'; stream='disconnect';
  assert.equal((await run('chat','standard')).state,'done');
  assert.deepEqual(calls.map(c=>c.options.method),['POST','GET','GET']);
  calls.length=0; stream='error';
  const failed=(await run('chat','standard')).results.testllm;
  assert.equal(failed.state,'failed'); assert.equal(failed.remoteStatus,'error');
  assert.doesNotMatch(failed.error,new RegExp(key));
  assert.deepEqual(calls.map(c=>c.options.method),['POST','GET']);
  calls.length=0; job='../different-job';
  assert.equal((await run('chat','standard')).state,'failed');
  assert.deepEqual(calls.map(c=>c.options.method),['POST']);
});

test('selected TestLLM modes have independent jobs, progress, consent and errors',async t=>{
  const base=sources.testllm.origin, endpoint=base+sources.testllm.path;
  const profile={protocol:'chat',model:'fixture',url:'https://models.test/v1'};
  const plan=modes=>planChecks(['testllm'],{testllm:base},profile.protocol,modes);
  for (const invalid of [[],['source'],['iq','invalid']]) assert.throws(()=>plan(invalid));
  const spec={...plan(['standard','iq','standard','cache']),profile};
  assert.deepEqual(spec.stages,['testllm-standard','testllm-iq','testllm-cache']);
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:site}});
  t.after(()=>{if (saved) Object.defineProperty(globalThis,'location',saved); else delete globalThis.location;});
  const posted=[], progress=[], key='fixture-mode-key';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (url===endpoint) {
      const {mode,api_key}=JSON.parse(options.body);
      assert.equal(api_key,key); posted.push(mode);
      return mode==='iq'?Response.json({error:'busy'},{status:429}):Response.json({job_id:'run-'+mode});
    }
    if (url.endsWith('/events')) return new Response('data: {"step":"done","progress":100}\n\n',{headers:{'Content-Type':'text/event-stream'}});
    const mode=url.split('run-').pop();
    return Response.json({mode,engines:{cache:{supported:true,total:3}}});
  });
  const controller=new AbortController();
  const run=(modes,notify)=>execute({spec,results:{}},{key,signal:controller.signal,
    permissions:{testllm:{submit:true,forward:true,endpoint,modes}},progress:(id,n,pct)=>{progress.push([id,pct]);notify?.(id,pct);}});
  const result=await run(spec.testllm.modes);
  assert.deepEqual(posted,['standard','iq','cache']);
  assert.deepEqual(Object.values(result.results).map(v=>v.state),['done','failed','done']);
  assert.equal(result.state,'partial');
  assert.equal(result.results['testllm-standard'].url,base+'/r/run-standard');
  assert.equal(result.results['testllm-cache'].url,base+'/r/run-cache');
  assert.ok(progress.some(([id,pct])=>id==='testllm-cache' && pct===100));
  posted.length=0;
  const limited=await run(['standard']);
  assert.deepEqual(posted,['standard']);
  assert.match(limited.results['testllm-iq'].error,/授权/);
  posted.length=0;
  const stopped=await run(spec.testllm.modes,(id,pct)=>{if (id==='testllm-standard' && pct===100) controller.abort();});
  assert.equal(stopped.state,'cancelled');
  assert.deepEqual(posted,['standard']);
});

test('BazaarLink sends only the authorized model key, even with an obsolete platform token',async t=>{
  const base=sources.bazaar.origin, endpoint=base+sources.bazaar.path;
  const saved=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:site}});
  t.after(()=>{if (saved) Object.defineProperty(globalThis,'location',saved); else delete globalThis.location;});
  const token='obsolete-bazaar-platform-token', seen=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    seen.push({url,options});
    return Response.json(options.method==='POST'?{runId:'fixture-job'}:{status:'completed'});
  });
  const run=key=>execute({spec:{profile:{model:'fixture',url:'https://models.test',protocol:'chat'},
    ...planChecks(['bazaar'],{bazaar:base},'chat',[])},results:{}},
    {key,permissions:{bazaar:{endpoint,token,submit:true,forward:true}},signal:new AbortController().signal,progress:()=>{}});
  assert.equal((await run('')).state,'failed');
  assert.equal(seen.length,0);
  assert.equal((await run('target-model-key')).state,'done');
  assert.deepEqual(seen.map(c=>c.url),[endpoint,endpoint+'/fixture-job']);
  assert.equal(JSON.parse(seen[0].options.body).apiKey,'target-model-key');
  assert.ok(seen.every(c=>!Object.hasOwn(c.options.headers,'Authorization')));
  assert.ok(!JSON.stringify(seen).includes(token) && !JSON.stringify(seen[1]).includes('target-model-key'));
});
