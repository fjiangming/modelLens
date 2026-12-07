const keyPrefix = 'modellens.public.key.v1:';
const protocols = {chat:'chat/completions', responses:'responses', messages:'messages'};
const filtered = '[已隐藏]';

const isLoopback=url=>url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
export function destination(base, protocol, siteOrigin, allowLocal=false) {
  if (!Object.hasOwn(protocols, protocol)) throw Error('请选择模型协议。');
  let url;
  try { url = new URL(base); } catch { throw Error('请输入完整的 HTTPS 模型地址。'); }
  const localModel=allowLocal && isLoopback(new URL(siteOrigin)) && isLoopback(url);
  if ((!localModel && url.protocol !== 'https:') || url.origin === siteOrigin || url.username || url.password ||
      url.search || url.hash || /[?#]/.test(base))
    throw Error('模型地址须为其他服务的 HTTPS 地址，并且不含认证信息、查询参数或片段。');
  const path = url.pathname.replace(/\/+$/, '');
  const suffix = '/' + protocols[protocol];
  url.pathname = path.endsWith(suffix) ? path : (path || '/v1') + suffix;
  return url.href;
}

export function vault(storage) {
  return {
    read(scope) { return scope ? storage.getItem(keyPrefix + scope) || '' : ''; },
    set(scope, key, remember) {
      if (!scope) return;
      if (remember && key) storage.setItem(keyPrefix + scope, key);
      else storage.removeItem(keyPrefix + scope);
    },
    clear() {
      for (const name of Object.keys(storage)) if (name.startsWith(keyPrefix)) storage.removeItem(name);
    }
  };
}

const sensitiveField = /authorization|(?:api|access|private)[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|cookie|credential|^headers$|^key$|^token$|^secret$|^x[-_]auth[-_]token$/i;

export function scrub(value, secrets = [], depth = 0, rawFields = true) {
  if (depth > 32) return '[嵌套数据已省略]';
  const clean = str => {
    for (const secret of secrets) {
      if (secret) str = str.split(secret).join(filtered);
    }
    return str.replace(/\bBearer\s+[A-Za-z0-9_.~+/=-]+/gi, 'Bearer ' + filtered)
      .replace(/\b(?:sk|rk)-[a-zA-Z0-9_-]{10,}/g, filtered)
      .replace(/([?&](?:key|api[-_]?key|token|access_token|secret|signature|x-amz-signature)=)[^&#\s]+/gi,'$1'+filtered);
  };
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(item => scrub(item, secrets, depth+1, rawFields));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !['__proto__','prototype','constructor'].includes(k))
      .map(([k,v]) => [rawFields ? clean(k) : k, sensitiveField.test(k) ? filtered : scrub(v,secrets,depth+1,rawFields || k==='raw')]));
  }
  return value;
}

export function outbound(url, {method='GET', body, headers={}, signal, directModel=false}, siteOrigin=location.origin) {
  const target=new URL(url);
  const local=directModel && method==='POST' && isLoopback(new URL(siteOrigin)) && isLoopback(target);
  if ((!local && target.protocol!=='https:') || target.origin===siteOrigin || target.username || target.password || /[?#]/.test(url))
    throw Error('接收地址无效。');
  return fetch(target.href,{method,headers,body,signal,mode:'cors',credentials:'omit',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer'});
}

export async function readLimited(response, limit=2*1024*1024) {
  const reader=response.body?.getReader();
  if (!reader) throw Error('未收到响应内容。');
  const decoder=new TextDecoder();
  let size=0, text='';
  while (true) {
    const {done,value}=await reader.read();
    if (done) return text+decoder.decode();
    size+=value.length;
    if (size>limit) { await reader.cancel(); throw Error('响应超过大小限制。'); }
    text+=decoder.decode(value,{stream:true});
  }
}

export async function responseJSON(response) {
  const data=JSON.parse(await readLimited(response));
  if (!data || typeof data!=='object' || Array.isArray(data)) throw new SyntaxError();
  return data;
}

export async function requestData(url, options, consume, timeoutMs=90000) {
  let res;
  try {
    const timeout=AbortSignal.timeout(timeoutMs);
    const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
    res=await outbound(url,{...options,signal});
    if (!res.ok) {
      const error=Error('接收方返回 HTTP '+res.status+'。');
      if (res.headers.get('content-type')?.includes('application/json')) {
        try {error.data=JSON.parse(await readLimited(res,65536));} catch {}
      }
      throw error;
    }
    return await consume(res);
  } catch (error) {
    if (error instanceof TypeError) throw Error('浏览器未能读取接收方响应，请核对网络、HTTPS 和接收方 CORS 策略。本站没有中转，已经提交的调用可能计费。');
    if (error instanceof SyntaxError) throw Error('接收方未返回有效的 JSON 对象。');
    if (error.name==='TimeoutError') throw Error('请求超过 '+timeoutMs/1000+' 秒，接收方可能仍在执行。');
    throw error;
  }
}

export function requestJSON(url, options={}, timeoutMs=90000) {
  return requestData(url,options,responseJSON,timeoutMs);
}
