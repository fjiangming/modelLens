import {createParser} from 'eventsource-parser';
import {sources,testllmModeIds} from '../catalog.mjs';
import {outbound,requestJSON,scrub} from './privacy.js';

const origin=sources.testllm.origin;

async function waitForJob(task,signal,onProgress) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
  const response=await outbound(origin+'/api/jobs/'+task+'/events',{headers:{Accept:'text/event-stream'},signal:deadline});
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw Error('TestLLM 未返回任务进度流。');
  }
  let terminal;
  const parser=createParser({onEvent(event) {
    if (terminal || (event.event && event.event!=='message')) return;
    const update=JSON.parse(event.data);
    if (Number.isFinite(update?.progress)) onProgress(Math.max(0,Math.min(100,Math.round(update.progress))));
    if (update?.step==='done' || update?.step==='error') terminal=update;
  }});
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let bytes=0;
  try {
    while (!terminal) {
      const {value,done}=await reader.read();
      if (done) throw Error('TestLLM 进度连接已结束。');
      bytes+=value.byteLength;
      if (bytes>256*1024) throw Error('TestLLM 进度流超过大小限制。');
      parser.feed(decoder.decode(value,{stream:true}));
    }
    return terminal;
  } finally {
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export async function runTestLLM(ctx,out,endpoint,apiKey,mode) {
  const profile=ctx.spec.profile;
  if (!testllmModeIds(profile.protocol).includes(mode)) throw Error('当前协议不支持所选 TestLLM 检测模式。');
  // The web form takes a base URL. Preserve custom deployment prefixes and an explicit /v1.
  const base=new URL(profile.url);
  const suffix=profile.protocol==='chat'?'/chat/completions':'/messages';
  let path=base.pathname.replace(/\/+$/,'');
  if (path.endsWith(suffix)) path=path.slice(0,-suffix.length);
  const body={protocol:profile.protocol==='chat'?'gpt':'claude',base_url:base.origin+path,api_key:apiKey,model:profile.model,mode};
  out.submittedAt=Date.now()/1000;
  try {
    const reply=await requestJSON(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:ctx.signal});
    const task=reply.job_id;
    if (typeof task!=='string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(task) || scrub(task,ctx.secrets)!==task)
      throw Error('TestLLM 未返回有效任务编号。');
    out.remoteId=task;
    out.url=origin+'/r/'+task;
    out.remoteStatus='submitted';
    let terminal;
    try {
      terminal=await waitForJob(task,ctx.signal,ctx.providerProgress);
    } catch {
      ctx.signal.throwIfAborted();
      // After a disconnect the report may already exist. Read it once without resubmitting.
      out.remoteStatus='disconnected';
    }
    if (terminal?.step==='error') {
      out.remoteStatus='error';
      out.raw=scrub(terminal,ctx.secrets);
      throw Error(typeof out.raw.message==='string'?out.raw.message:'TestLLM 报告任务失败。');
    }
    const report=await requestJSON(origin+'/api/reports/'+task,{signal:ctx.signal},30000);
    out.raw=scrub(report,ctx.secrets);
    if (report.mode!==mode || !report.engines || typeof report.engines!=='object' || Array.isArray(report.engines))
      throw Error('TestLLM 未返回所选模式的检测报告。');
    out.remoteStatus='done';
    out.verdict=out.raw.verdict;
    const {iq,cache,think,origin:attribution}=report.engines;
    if ((mode==='iq' && (!iq || iq.timeout || ['timeout','failed'].includes(iq.level))) ||
        (mode==='cache' && (!cache?.supported || !cache.total)) ||
        (mode==='think' && !think) || (mode==='source' && !attribution))
      out.state='partial';
  } catch (error) {
    if (error.data) out.raw=scrub(error.data,ctx.secrets);
    if (out.remoteStatus==='disconnected')
      throw Error('TestLLM 进度连接中断，未能读取报告。可稍后打开第三方原报告查看本次任务。');
    throw error;
  }
}
