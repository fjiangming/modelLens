import {banks,protocolIssue,sourceBase,sources,testllmModeIds,testllmModes} from '../catalog.mjs';
import {cachePrefix,questionPrompt,sampling} from './sampling.js';
import {sample} from './model.js';
import {destination,requestJSON,scrub} from './privacy.js';
import {runTestLLM} from './testllm.js';
import {runTrace} from './modeltrace.js';
import {workerCall} from './worker-call.js';

const now=()=>Date.now()/1000;
const median=points=>{
  if (!points.length) return null;
  const sorted=[...points].sort((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
};
const sum=(items,field)=>items.reduce((n,row)=>n+row[field],0);
function fraction(value) {
  if (value.length>128) return null;
  const number=value.replace(/(?<=\d),(?=\d{3}(?:\D|$))/g,'');
  const ratio=/^([+-]?\d+)\/(\d+)$/.exec(number);
  if (ratio) return BigInt(ratio[2])===0n?null:[BigInt(ratio[1]),BigInt(ratio[2])];
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(number)) return null;
  const digits=number.split('.')[1] || '';
  return [BigInt(number.replace('.','')),10n**BigInt(digits.length)];
}
function maintainedAnswer(text,answer,id) {
  const response=text.trim().normalize('NFKC');
  const line=new RegExp('^(?:(?:\\['+id+'\\]|'+id+')\\s+)?(?:FINAL|最终答案|答案)\\s*:\\s*(.+)$','im');
  const marked=response.split(/\r?\n/).reverse().map(part=>line.exec(part.trim())).find(Boolean);
  const actual=(marked?marked[1]:response).trim().toLowerCase();
  const expected=answer.normalize('NFKC').trim().toLowerCase();
  const reference=fraction(expected);
  if (reference) {
    const value=fraction(actual);
    return value!==null && value[0]*reference[1]===reference[0]*value[1];
  }
  if (expected.includes(',')) {
    const ordered=s=>s.replace(/^[<(\[]+|[>)\]]+$/g,'').split(',').map(x=>x.trim()).join(',');
    return ordered(actual)===ordered(expected);
  }
  return actual===expected;
}
function matches(text,{answer,bankKey:key,id}) {
  if (banks[key]?.format==='markdown') return maintainedAnswer(text,answer,id);
  const final=(text.trim().split(/\r?\n/).at(-1)||'').replace(/^\s*(?:FINAL|答案)\s*[:：]\s*/i,'').trim();
  if (['gsm8k','mgsm-zh'].includes(key)) {
    const number=str=>str.replace(/,/g,'').trim();
    return /^[-+]?\d+(?:\.\d+)?$/.test(number(final)) && Number(number(final))===Number(number(answer));
  }
  const expected=answer.trim().normalize('NFKC').toLowerCase();
  const answerText=expected.includes('\n')?text.trim().split(/^(?:FINAL|答案)\s*[:：]\s*/im).at(-1).trim():final;
  return answerText.normalize('NFKC').toLowerCase()===expected;
}
async function reasoning(ctx,out) {
  out.rows=[];
  const summary=out.targetSummary={correct:0,wrong:0,scored:0,errors:0,missing:0,unscored:0,total:ctx.spec.questions.length};
  for (const q of ctx.spec.questions) {
    const target=await ctx.ask(questionPrompt(q.text),{maxTokens:ctx.spec.maxTokens});
    const status=target.error?'error':!target.text.trim()?'missing':matches(target.text,q)?'correct':'wrong';
    out.rows.push({id:q.id,bankKey:q.bankKey,target:{...target,grade:{status}}});
    summary[status==='error'?'errors':status]++;
    if (status==='correct' || status==='wrong') summary.scored++;
    else out.state='partial';
  }
  if (summary.errors===summary.total && summary.total) out.state='failed';
}
async function cache(ctx,out) {
  out.groups={};
  const seed=ctx.spec.cacheSeed ??= crypto.getRandomValues(new Uint32Array(1))[0];
  const blocks=ctx.spec.blocks ??= sampling.blocks;
  for (const group of sampling.cacheGroups) {
    const trials={rounds:[]};
    out.groups[group]={target:trials};
    for (let i=1;i<=ctx.spec.rounds;i++) {
      ctx.signal.throwIfAborted();
      const base=await cachePrefix(seed,group,i,blocks);
      const first='A '+base, suffix='\nReturn only RED.';
      const warmup=await ctx.ask('',{prefix:first,suffix,maxTokens:sampling.cacheMax});
      const row={round:i,warmup};
      if (!warmup.error) row.read=await ctx.ask('',{prefix:group==='head'?'B '+base:first,
        suffix:group==='tail'?'\nReturn only TAN.':suffix,maxTokens:sampling.cacheMax});
      trials.rounds.push(row);
    }
    const reported=trials.rounds.map(r=>r.read).filter(r=>r && r.cachedTokens!=null);
    const readLatencies=trials.rounds.map(r=>r.read?.latencyMs).filter(Number.isFinite);
    const paired=reported.filter(r=>r.inputTokens>0);
    const hits=reported.filter(r=>r.cachedTokens>0).length;
    Object.assign(trials,{reported:reported.length,hits,readTokens:reported.length?sum(reported,'cachedTokens'):null,
      hitRatio:reported.length?hits/reported.length:null,
      tokenRatio:paired.length?sum(paired,'cachedTokens')/sum(paired,'inputTokens'):null,
      medianLatency:median(readLatencies)});
    if (reported.length!==ctx.spec.rounds) out.state='partial';
  }
}
async function rewrite(ctx,out) {
  out.rounds=[];
  for (let i=0;i<ctx.spec.rounds;i++) {
    const marker=crypto.randomUUID().slice(0,12);
    const [expected,label]=[[JSON.stringify({label:marker}),'JSON 格式'],['已登记 '+marker,'中文回执'],['BEGIN\n'+marker+'\nEND','多行边界']][i%3];
    const target=await ctx.ask('请原样返回以下内容，不要补充说明：\n'+expected,{maxTokens:sampling.rewriteMax});
    out.rounds.push({expected,label,target:{...target,matches:target.error?null:target.text.trim()===expected}});
  }
  const valid=out.rounds.filter(r=>r.target.matches!==null);
  out.abnormal=valid.length?valid.filter(r=>!r.target.matches).length:null;
  out.verdict=!valid.length?'证据不足':out.abnormal?'输出有差异，原因待复核':'本次样本符合要求';
  if (valid.length!==ctx.spec.rounds) out.state=valid.length?'partial':'failed';
}
async function latency(ctx,out) {
  const samples=[];
  for (let i=0;i<ctx.spec.rounds;i++) samples.push(await ctx.ask('Return only READY. '+crypto.randomUUID(),{maxTokens:sampling.latencyMax,stream:true}));
  const received=samples.filter(r=>!r.error);
  const times=received.map(r=>r.latencyMs).sort((a,b)=>a-b);
  const first=received.map(r=>r.ttftMs).filter(Number.isFinite);
  out.target={samples,requested:samples.length,successful:received.length,streamed:first.length,
    jsonResponses:received.filter(r=>r.responseMode==='json').length,medianTTFT:median(first),p50:median(times),
    p95:times.length?times[Math.ceil(.95*times.length)-1]:null};
  if (first.length!==samples.length) out.state=received.length?'partial':'failed';
}
async function fingerprint(ctx,out) {
  const version=await (await fetch('/data/fingerprint/version.json',{credentials:'omit',redirect:'error',signal:ctx.signal})).json();
  Object.assign(out,{snapshot:version.id,detectorHash:version.detectorHash,builtAt:version.builtAt,sdk:version.sdk,sdkHash:version.sdkHash});
  const samples=[];
  const worker=new Worker('/fingerprint.js',{type:'module',credentials:'omit'});
  let analysis;
  try {
    const call=data=>workerCall(worker,{...data,sdkHash:version.sdkHash},ctx.signal);
    const challenges=await call({op:'start',count:sampling.fingerprintSamples});
    if (!Array.isArray(challenges) || challenges.length!==sampling.fingerprintSamples ||
        challenges.some(c=>typeof c?.prompt!=='string' || c.prompt.length>8000 || !Number.isSafeInteger(c.expected_count)))
      throw Error('Dubias 挑战格式无效。');
    for (const c of challenges) samples.push({...await ctx.ask(c.prompt,{maxTokens:sampling.fingerprintMax}),prompt:c.prompt,expectedCount:c.expected_count});
    analysis=await call({op:'score',outputs:samples.map(s=>({text:s.text||'',expected_count:s.expectedCount})),version});
  } finally {worker.terminate();}
  analysis.results=analysis.results.slice(0,5);
  const norm=s=>s.toLowerCase().replace(/[._]/g,'-');
  const covered=version.models.some(m=>norm(m)===norm(ctx.spec.profile.model));
  out.target={samples,analysis,covered,verdict:!covered?'声称型号未收录':analysis.decision==='scored'?'库内候选，供复核':'证据不足'};
  if (analysis.decision!=='scored') out.state=samples.every(s=>s.error)?'failed':'partial';
}
const pause=(ms,signal)=>new Promise((resolve,reject)=>{
  signal.throwIfAborted();
  const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve();},ms);
  function cancel() {clearTimeout(timer); reject(signal.reason);}
  signal.addEventListener('abort',cancel,{once:true});
});
export function planChecks(selected,bases,protocol,requestedModes) {
  let modes=[];
  if (selected.includes('testllm')) {
    if (!Array.isArray(requestedModes) || !requestedModes.length) throw Error('请至少选择一种 TestLLM 检测模式。');
    const allowed=testllmModeIds(protocol);
    if (requestedModes.some(mode=>!allowed.includes(mode))) throw Error('当前协议不支持所选 TestLLM 检测模式。');
    modes=[...new Set(requestedModes)];
  }
  const steps=selected.flatMap(kind=>{
    if (Object.hasOwn(checks,kind)) return [{id:kind}];
    if (!Object.hasOwn(sources,kind)) throw Error('检测项目已停用或不存在。');
    if (sources[kind].execution==='browser') return [{id:kind,kind,name:sources[kind].name,execution:'browser'}];
    const source={kind,url:bases[kind],name:sources[kind].name};
    if (kind!=='testllm') return [{...source,id:kind}];
    return modes.map(mode=>({...source,id:'testllm-'+mode,name:'TestLLM · '+testllmModes[mode].label,mode}));
  });
  const plan={stages:steps.map(step=>step.id),sources:steps.filter(step=>step.kind)};
  if (modes.length) plan.testllm={modes};
  return plan;
}

async function remote(ctx,out,id,snapshot) {
  const source=sources[id], consent=ctx.permissions[id], profile=ctx.spec.profile;
  const issue=protocolIssue(id,profile.protocol);
  if (issue) throw Error(issue);
  const base=sourceBase(id,snapshot?.url,location.origin), endpoint=base+source.path;
  if (!base || snapshot?.url!==base || !consent?.submit || consent.endpoint!==endpoint || (ctx.key && !consent.forward))
    throw Error('缺少与本次检测服务地址匹配的接收授权。');
  destination(profile.url,profile.protocol,location.origin);
  const apiKey=consent.forward?ctx.key:'', headers={'Content-Type':'application/json'};
  if (source.requiresModelKey && !apiKey) throw Error(source.name+' 需要本次授权的待测模型密钥。');
  if (id==='testllm') {
    const mode=snapshot.mode ?? ctx.spec.testllm?.mode ?? 'standard';
    if (snapshot.mode && (!Array.isArray(consent.modes) || !consent.modes.includes(mode)))
      throw Error('所选 TestLLM 模式缺少本次授权。');
    return runTestLLM(ctx,out,endpoint,apiKey,mode);
  }
  if (source.platformKey!==false && consent.token) headers.Authorization='Bearer '+consent.token;
  const body=id==='cctest'?{url:profile.url,model:profile.model,apiKey,checkTokenUsage:false,attributionOnly:true}:
    {baseUrl:profile.url,modelId:profile.model,apiKey,upstreamFormat:{chat:'openai',messages:'anthropic',responses:'openai-responses'}[profile.protocol]};
  const signal=ctx.signal;
  const raw=await requestJSON(endpoint,{method:'POST',headers,body:JSON.stringify(body),signal});
  const task=raw[id==='cctest'?'taskId':'runId'];
  if (typeof task!=='string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(task) || scrub(task,ctx.secrets)!==task)
    throw Error('供应方未返回可用于查询的任务 ID，请查看平台记录。');
  Object.assign(out,{remoteId:task,submittedAt:now()});
  const pollHeaders=headers.Authorization?{Authorization:headers.Authorization}:{};
  for (let i=0;i<120;i++) {
    if (i) await pause(5000,signal);
    const data=scrub(await requestJSON(endpoint+'/'+encodeURIComponent(task),{headers:pollHeaders,signal}),ctx.secrets);
    out.remoteStatus=String(data.status||'').toLowerCase();
    if (['done','completed','finished','success','failed','error','cancelled','canceled','stopped','aborted'].includes(out.remoteStatus)) {
      out.raw=data;
      out.verdict=data.verdictKey || data.identityAssessment?.verdict || out.remoteStatus;
      const link=data.reportUrl || data.shareUrl;
      try { const u=new URL(link); if (u.origin===source.origin && !u.username && !u.password) out.url=u.href; } catch {}
      if (['failed','error','cancelled','canceled','stopped','aborted'].includes(out.remoteStatus)) out.state='partial';
      return;
    }
  }
  throw Error('查询已到时限，可用任务 ID 到第三方查询。');
}
const checks={reasoning,cache,rewrite,performance:latency,fingerprint};
export async function execute(run,{key,permissions,signal,progress}) {
  const secrets=[key,...Object.values(permissions).map(p=>p.token)].filter(Boolean).sort((a,b)=>b.length-a.length);
  let calls=0;
  const ctx={spec:run.spec,key,permissions,signal,secrets};
  for (const id of run.spec.stages) {
    if (signal.aborted) break;
    const out=run.results[id]={state:'running',started:now()};
    progress(id,calls);
    ctx.providerProgress=percent=>progress(id,calls,percent);
    ctx.ask=async (prompt,options)=>{
      signal.throwIfAborted();
      progress(id,++calls);
      try {return scrub(await sample(run.spec.profile,key,prompt,signal,options),secrets,0,false);}
      catch (e) {signal.throwIfAborted(); return {text:'',error:scrub(e.message,secrets)};}
    };
    try {
      const snapshot=run.spec.sources?.find(source=>source.id===id);
      const kind=snapshot?.kind ?? id;
      if (kind==='modeltrace') await runTrace(out,ctx.ask,signal);
      else if (Object.hasOwn(sources,kind)) await remote(ctx,out,kind,snapshot);
      else if (Object.hasOwn(checks,id)) await checks[id](ctx,out);
      else throw Error('检测项目已停用或不存在。');
      if (out.state==='running') out.state='done';
    } catch (e) {out.state=signal.aborted?'cancelled':'failed';out.error=signal.aborted?'用户已停止检测。':scrub(e.message,secrets);}
    out.ended=now();
  }
  run.updated=now();
  const states=Object.values(run.results).map(result=>result.state);
  run.state=signal.aborted?'cancelled':states.every(state=>state==='done')?'done':states.every(state=>state==='failed')?'failed':'partial';
  return scrub(run,secrets,0,false);
}
