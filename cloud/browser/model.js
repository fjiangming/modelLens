import {destination, requestData, responseJSON} from './privacy.js';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const parts = content => (Array.isArray(content) ? content : []).filter(part =>
  ['text','output_text'].includes(part?.type) && typeof part.text==='string').map(part=>part.text).join('');

function answerText(data,protocol) {
  if (protocol==='messages') return parts(data.content);
  if (protocol==='responses') return data.output_text ?? (data.output || []).map(item=>parts(item.content)).join('');
  const content=data.choices?.[0]?.message?.content;
  return typeof content==='string'?content:parts(content);
}

async function readStream(response,protocol,start,verifySample) {
  const {createParser}=await import('eventsource-parser');
  const reader=response.body?.getReader();
  if (!reader) throw Error('未收到流式响应内容。');
  const decoder=new TextDecoder(), usage={};
  let text='', finalText='', ttftMs=null, bytes=0, terminal=false, chatFinished=false;
  function append(delta) {
    if (typeof delta!=='string') return;
    if (ttftMs===null && delta.trim()) ttftMs=Math.round(performance.now()-start);
    text+=delta;
  }
  const parser=createParser({onEvent(event) {
    if (terminal || !event.data.trim()) return;
    if (event.event==='ping') return;
    if (event.event==='error') throw Error('模型服务返回流式错误。');
    if (protocol==='chat' && event.data.trim()==='[DONE]') {terminal=true;return;}
    let data;
    try {data=JSON.parse(event.data);} catch {throw Error('流式事件中的 JSON 无效。');}
    const type=data?.type || event.event;
    if (!data || typeof data!=='object' || Array.isArray(data)) throw Error('流式事件格式无效。');
    if (data.error || ['error','response.failed','response.incomplete'].includes(type))
      throw Error('模型服务返回错误或未完成流式输出。');
    if (protocol==='chat') {
      const choice=data.choices?.[0], delta=choice?.delta?.content;
      if (verifySample && (choice?.delta?.refusal || ['content_filter','length'].includes(choice?.finish_reason)))
        throw Error('模型拒答或输出达到上限，此次指纹样本未计入评分。');
      append(typeof delta==='string'?delta:parts(delta));
      Object.assign(usage,data.usage);
      if (choice?.finish_reason) chatFinished=true;
    } else if (protocol==='messages') {
      if (verifySample && ['refusal','max_tokens'].includes(data.delta?.stop_reason))
        throw Error('模型拒答或输出达到上限，此次指纹样本未计入评分。');
      if (type==='content_block_start' && data.content_block?.type==='text') append(data.content_block.text);
      if (type==='content_block_delta' && data.delta?.type==='text_delta') append(data.delta.text);
      if (type==='message_start') Object.assign(usage,data.message?.usage);
      if (type==='message_delta') Object.assign(usage,data.usage);
      if (type==='message_stop') terminal=true;
    } else {
      if (verifySample && type==='response.refusal.delta') throw Error('模型拒答，此次指纹样本未计入评分。');
      if (type==='response.output_text.delta') append(data.delta);
      if (type==='response.completed') {
        if (data.response?.error || ['failed','incomplete'].includes(data.response?.status)) throw Error('模型未完成流式输出。');
        Object.assign(usage,data.response?.usage);
        if (data.response) finalText=answerText(data.response,protocol);
        terminal=true;
      }
    }
  }});
  try {
    while (!terminal) {
      const {done,value}=await reader.read();
      if (done) {
        parser.feed(decoder.decode());
        if (!terminal && !chatFinished) throw Error('流式连接在完成标记前中断。');
        break;
      }
      bytes+=value.byteLength;
      if (bytes>2*1024*1024) throw Error('流式响应超过大小限制。');
      parser.feed(decoder.decode(value,{stream:true}));
    }
    return {text:text || finalText,usage,ttftMs,responseMode:'sse'};
  } finally {
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export async function sample(profile, key, prompt, signal, {maxTokens=256, prefix='', suffix='', stream=false, verifySample=false} = {}) {
  const {protocol,model}=profile;
  const url=destination(profile.url, protocol, location.origin,true);
  const headers={'Content-Type':'application/json'};
  const body={model,stream};
  if (stream) headers.Accept='text/event-stream, application/json';
  const text=prefix ? prefix+suffix : prompt;
  if (key) headers[protocol==='messages'?'x-api-key':'Authorization']=protocol==='messages'?key:'Bearer '+key;
  if (protocol==='messages') {
    headers['anthropic-version']='2023-06-01';
    headers['anthropic-dangerous-direct-browser-access']='true';
    body.max_tokens=maxTokens;
    body.messages=[{role:'user',content:prefix ? [
      {type:'text',text:prefix,cache_control:{type:'ephemeral'}},{type:'text',text:suffix}
    ] : text}];
  } else if (protocol==='responses') {
    body.input=text;
    body.max_output_tokens=maxTokens;
    if (verifySample) body.store=false;
  } else {
    body.messages=[{role:'user',content:text}];
    body[profile.modernLimits?'max_completion_tokens':'max_tokens']=maxTokens;
    if (stream) body.stream_options={include_usage:true};
  }
  const start=performance.now();
  const result=await requestData(url,{method:'POST',body:JSON.stringify(body),headers,signal,directModel:true},async response=>{
    if (stream && response.headers.get('content-type')?.toLowerCase().split(';')[0].trim()==='text/event-stream')
      return readStream(response,protocol,start,verifySample);
    const data=await responseJSON(response);
    if (data.error || data.status==='failed' || (stream && data.status==='incomplete')) throw Error('模型服务报告请求失败。');
    if (verifySample && (data.choices?.[0]?.message?.refusal || ['length','content_filter'].includes(data.choices?.[0]?.finish_reason) ||
        ['max_tokens','refusal'].includes(data.stop_reason) || data.output?.some(item=>item.content?.some?.(part=>part.type==='refusal'))))
      throw Error('模型拒答或输出达到上限，此次指纹样本未计入评分。');
    return {text:answerText(data,protocol),usage:data.usage || {},ttftMs:null,responseMode:'json'};
  });
  const latencyMs=Math.round(performance.now()-start);
  if (stream && (typeof result.text!=='string' || !result.text.trim())) throw Error('流式请求未收到可见文本。');
  const usage=result.usage;
  const cached=count(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ??
    usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens);
  let input=count(usage.prompt_tokens ?? usage.input_tokens);
  if (protocol==='messages' && input!==null) input+=(cached||0)+(count(usage.cache_creation_input_tokens)||0);
  return {text:typeof result.text==='string'?result.text:'',latencyMs,ttftMs:result.ttftMs,...(stream?{responseMode:result.responseMode}:{}),
    inputTokens:input, cachedTokens:cached, outputTokens:count(usage.completion_tokens ?? usage.output_tokens)};
}
