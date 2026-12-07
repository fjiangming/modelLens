import {sample} from './model.js';
import {workerCall} from './worker-call.js';
import {scrub} from './privacy.js';

async function asset(path,signal) {
  const response=await fetch(path,{credentials:'omit',redirect:'error',mode:'same-origin',signal});
  if (!response.ok) throw Error('ModelTrace 快照读取失败，请刷新页面后重试。');
  return response;
}


export async function runTrace(out,ask,signal) {
  const version=await (await asset('/modeltrace/version.json',signal)).json();
  if (!/^[a-f0-9]{40}$/.test(version.commit) || !/^[a-f0-9]{64}$/.test(version.bankHash)) throw Error('ModelTrace 版本清单无效。');
  const base='/modeltrace/'+version.commit+'/';
  const buffer=await (await asset(base+'unified_bank.json',signal)).arrayBuffer();
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),n=>n.toString(16).padStart(2,'0')).join('');
  if (digest!==version.bankHash) throw Error('ModelTrace 指纹库校验失败，请刷新后重试。');
  Object.assign(out,{execution:'browser',snapshot:version.commit,bankHash:digest});
  const worker=new Worker(base+'worker.js',{type:'module',credentials:'omit'});
  try {
    const {challenges,modelCount}=await workerCall(worker,{op:'start',bank:buffer},signal,[buffer]);
    if (!Array.isArray(challenges) || challenges.length!==6 || challenges.some(c=>typeof c.prompt!=='string' ||
        c.prompt.length>8000 || !Number.isSafeInteger(c.expected_count) || c.expected_count<80 || c.expected_count>1000))
      throw Error('ModelTrace 挑战格式无效。');
    const outputs=[], attempts=out.attempts=[];
    for (const c of challenges) {
      signal.throwIfAborted();
      const reply=await ask(c.prompt,{maxTokens:4096});
      const threshold=Math.max(80,Math.ceil(c.expected_count*.55));
      const text=(reply.text || '').slice(0,48000);
      const parsed=reply.error?0:await workerCall(worker,{op:'count',text},signal);
      attempts.push({expected:c.expected_count,parsed,valid:parsed>=threshold,...(reply.error?{error:reply.error}:{})});
      if (reply.error) break; // An unreadable response can already have been billed.
      if (parsed>=threshold) outputs.push({text,expected_count:c.expected_count});
      if (outputs.length===3) break;
    }
    const test={received:outputs.length,attempted:attempts.length,requested:3};
    const error=attempts.find(a=>a.error)?.error;
    const raw=out.raw=outputs.length===3?await workerCall(worker,{op:'score',outputs},signal):
      {decision:'insufficient',used_outputs:outputs.length,results:[],reject_reason_zh:'有效样本不足 3 份。'};
    raw.api_test=test;
    raw.bank={model_count:modelCount};
    if (!['accept','reject','insufficient'].includes(raw.decision)) throw Error('ModelTrace 判定格式无效。');
    out.verdict=raw.decision==='accept'?raw.accepted_model_name:raw.reject_reason_zh || raw.decision;
    out.state=raw.decision==='insufficient'?(error && !outputs.length?'failed':'partial'):'done';
    if (error) out.error=error;
  } finally {worker.terminate();}
}

export async function workbenchTrace(profile,key,signal,progress) {
  const out={state:'running',started:Date.now()/1000};
  try {
    await runTrace(out,async(prompt,options)=>{
      progress();
      try {return scrub(await sample(profile,key,prompt,signal,options),[key],0,false);}
      catch (error) {signal.throwIfAborted(); return {error:error.message};}
    },signal);
  } catch (error) {
    signal.throwIfAborted();
    Object.assign(out,{state:'failed',error:error.message});
  }
  out.ended=Date.now()/1000;
  return scrub(out,[key],0,false);
}
