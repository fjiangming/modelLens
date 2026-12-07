import assert from 'node:assert/strict';
import test from 'node:test';
import {execute} from '../cloud/browser/diagnostics.js';
import {sample} from '../cloud/browser/model.js';
import {cachePrefix} from '../cloud/browser/sampling.js';
import {estimateUsage} from '../cloud/browser/usage.js';

const profile={url:'https://model.example.test/v1',model:'fixture',protocol:'chat'};
const signal=new AbortController().signal;
const encoder=new TextEncoder();
const event=data=>'data: '+JSON.stringify(data)+'\n\n';
const packet=text=>new Response(text,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
function site(t) {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin:'https://lens.example.test'}});
  t.after(()=>{if (previous) Object.defineProperty(globalThis,'location',previous); else delete globalThis.location;});
}

test('cache presets reproduce the same prompts across channels and change only the estimated cache input',async()=>{
  for (const blocks of [768,1536]) {
    const prefix=await cachePrefix(0,'same',1,blocks);
    assert.match(prefix,/^[a-f0-9]{8}( [a-f0-9]{8})+$/);
    assert.equal(prefix.length,9*blocks-1);
    assert.equal(await cachePrefix(0,'same',1,blocks),prefix);
    for (const args of [[1,'same',1],[0,'head',1],[0,'same',2]])
      assert.notEqual(await cachePrefix(...args,blocks),prefix);
  }
  const budget=blocks=>estimateUsage({stages:['cache','performance'],rounds:10,blocks});
  assert.deepEqual(budget().total,budget(768).total);
  const daily=budget(768),long=budget(1536);
  assert.deepEqual(long.input.map((n,i)=>n-daily.input[i]),[60*768*4,60*768*8]);
  assert.deepEqual(long.rows[1],daily.rows[1]);
  assert.deepEqual(long.output,daily.output);
  assert.equal(budget(0).total,null);
});

test('all three protocols time only visible deltas, keep usage, and wait for completion',async t=>{
  site(t);
  let clock=0,frames;
  t.mock.method(performance,'now',()=>clock);
  const fetch=t.mock.method(globalThis,'fetch',async()=>packet(new ReadableStream({
    pull(controller) {
      if (!frames.length) {controller.close();return;}
      const [at,chunk]=frames.shift();
      clock=at;
      controller.enqueue(chunk);
    }
  },{highWaterMark:0})));
  const cases={
    chat:[
      {choices:[{delta:{role:'assistant',content:''}}]},
      {choices:[{delta:{content:'可'}}]},
      {choices:[{delta:{content:'见'},finish_reason:'stop'}]},
      {choices:[],usage:{prompt_tokens:12,completion_tokens:2}},'data: [DONE]\n\n'
    ],
    responses:[
      {type:'response.created'},{type:'response.output_text.delta',delta:'可'},
      {type:'response.output_text.delta',delta:'见'},
      {type:'response.completed',response:{usage:{input_tokens:12,output_tokens:2}}}
    ],
    messages:[
      {type:'message_start',message:{usage:{input_tokens:12}}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'可'}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'见'}},
      {type:'message_delta',usage:{output_tokens:2}},{type:'message_stop'}
    ]
  };
  for (const [protocol,[meta,first,second,...end]] of Object.entries(cases)) {
    clock=0;
    const initial=encoder.encode(event(first));
    const cut=initial.indexOf(0xe5)+1; // Split the first Chinese character across network chunks.
    assert.ok(cut>0);
    frames=[[5,encoder.encode(': keep-alive\n\n'+event(meta))],[20,initial.slice(0,cut)],[35,initial.slice(cut)],
      [70,encoder.encode(event(second))],[110,encoder.encode(end.map(x=>typeof x==='string'?x:event(x)).join(''))]];
    const result=await sample({...profile,protocol},'fixture-only','short',signal,{stream:true,maxTokens:32});
    assert.deepEqual([result.text,result.ttftMs,result.latencyMs,result.inputTokens,result.outputTokens],['可见',35,110,12,2]);
    const [,opts]=fetch.mock.calls.at(-1).arguments;
    const body=JSON.parse(opts.body);
    assert.equal(body.stream,true);
    assert.deepEqual(body.stream_options,protocol==='chat'?{include_usage:true}:undefined);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
  }
});

test('cache coverage keeps explicit zeroes, missing cache counters and missing input counts distinct',async t=>{
  site(t);
  let calls=0;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    assert.equal(JSON.parse(opts.body).stream,false);
    const pair=Math.floor(calls/2)%4, read=++calls%2===0;
    const usage={prompt_tokens:100};
    if (read && pair!==2) usage.prompt_tokens_details={cached_tokens:[20,0,null,80][pair]};
    if (read && pair===3) delete usage.prompt_tokens;
    return Response.json({choices:[{message:{content:'RED'}}],usage});
  });
  const run={spec:{stages:['cache'],profile,rounds:4,blocks:768,cacheSeed:42},results:{}};
  const {results}=await execute(run,{permissions:{},signal,progress:()=>{}});
  assert.equal(calls,24);
  assert.equal(results.cache.state,'partial');
  for (const {target} of Object.values(results.cache.groups)) {
    assert.deepEqual([target.hits,target.reported,target.hitRatio,target.readTokens,target.tokenRatio],[2,3,2/3,100,.1]);
  }
});

test('latency reports count valid SSE and buffered JSON separately and never retry incomplete requests',async t=>{
  site(t);
  const chunk=event({choices:[{delta:{content:'READY'}}]});
  const json=Response.json({choices:[{message:{content:'READY'}}]});
  const replies=[packet(chunk+'data: [DONE]\n\n'),json,packet(chunk),packet('event: error\ndata: {}\n\n')];
  const fetch=t.mock.method(globalThis,'fetch',async()=>replies.shift());
  const run={spec:{stages:['performance'],profile,rounds:4,blocks:1536},results:{}};
  const completed=await execute(run,{permissions:{},signal,progress:()=>{}});
  assert.equal(fetch.mock.callCount(),4);
  for (const call of fetch.mock.calls) {
    const body=JSON.parse(call.arguments[1].body);
    assert.match(body.messages[0].content,/^Return only READY\. [\w-]+$/);
    assert.equal(body.stream,true);
  }
  const out=completed.results.performance;
  assert.equal(out.state,'partial');
  const {successful,requested,jsonResponses,streamed,samples,medianTTFT,p50,p95}=out.target;
  assert.deepEqual([successful,requested,jsonResponses,streamed],[2,4,1,1]);
  assert.equal(medianTTFT,samples[0].ttftMs);
  assert.equal(samples[1].ttftMs,null);
  assert.match(samples[2].error,/中断/);
  assert.match(samples[3].error,/错误/);
  assert.ok(p50>=0 && p95>=p50);
});
