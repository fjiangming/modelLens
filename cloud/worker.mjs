import {isAdmin} from './access.mjs';
import {banks, defaultEndpoints, hostedIds, initial, isLocalPreview, mergeDubiasChecks, publicSettings, sources, validateSettings, withoutLegacyEvalScope} from './catalog.mjs';

const json = (data,status=200) => Response.json(data,{status});
const failure = (message,status) => json({error:message},status);
const publicAssets=new Set(['/','/site.css','/public.js','/vendor/lucide.js','/report-core.js','/report-providers.js','/report-ui.js',
  '/fingerprint.js','/data/fingerprint/unified_bank.json','/data/fingerprint/shared_detector.bin','/data/fingerprint/version.json',
  '/licenses.txt','/modeltrace/version.json','/data/resources.json']);
const privateAssets=new Set(['/admin','/admin/','/admin/app.js']);
const catalogSchema=7;

async function readSettingsBody(request,defaults) {
  if (!request.body) throw Error('缺少配置');
  const reader=request.body.getReader();
  const parts=[];
  let size=0;
  while (true) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>64*1024) { await reader.cancel(); throw Error('配置超过 64 KiB'); }
    parts.push(value);
  }
  return validateSettings(JSON.parse(await new Blob(parts).text()),defaults);
}

async function withEndpointDefaults(response,defaults,onlyEnabled=false) {
  if (!response.ok || !Object.keys(defaults).length) return response;
  const config=await response.json();
  const endpoints={...config.endpoints};
  for (const [id,base] of Object.entries(defaults)) {
    if (!onlyEnabled || config.checks.includes(id)) endpoints[id] ??= base;
  }
  return json({...config,endpoints},response.status);
}

export class SiteSettings {
  constructor(state) { this.storage=state.storage; }
  async fetch(request) {
    const read=request.method==='GET';
    const next=read?null:await request.json();
    return this.storage.transaction(async tx=>{
      const stored=await tx.get('site');
      let {catalogVersion,...current}=stored || initial;
      const previousVersion=catalogVersion ?? 1;
      if (stored && previousVersion<catalogSchema) {
        current=withoutLegacyEvalScope(current);
        if (previousVersion<2 && !current.checks.includes('testllm')) current.checks=[...current.checks,'testllm'];
        current.checks=mergeDubiasChecks(current.checks);
        const newBanks=Object.keys(banks).filter(id=>(banks[id].since ?? 1)>previousVersion);
        current.banks=[...new Set([...current.banks,...newBanks])];
        current.revision++;
        await tx.put('site',{...current,catalogVersion:catalogSchema});
      }
      if (read) return json(new URL(request.url).pathname==='/public'?publicSettings(current):current);
      if (current.revision!==next.revision) return failure('配置已更新，请重新载入后编辑。',409);
      const state={...next,revision:current.revision+1};
      await tx.put('site',{...state,catalogVersion:catalogSchema});
      return json(state);
    });
  }
}

function secure(response,admin,origin,previewPort,path='') {
  const headers=new Headers(response.headers);
  const connect=admin ? "'self'" : ["'self'",'https:',...(isLocalPreview(origin,previewPort)?['http://127.0.0.1:*','http://localhost:*','http://[::1]:*']:[])].join(' ');
  headers.set('Content-Security-Policy',path.endsWith('/worker.js')?"default-src 'none'; script-src 'self'; connect-src 'none'; worker-src 'none'":
    path==='/fingerprint.js'?"default-src 'none'; connect-src 'self'; worker-src 'none'":
    "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self' data:; connect-src "+connect+"; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'");
  headers.set('Referrer-Policy','no-referrer');
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('X-Frame-Options','DENY');
  headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  headers.set('Cache-Control','no-store');
  return new Response(response.body,{status:response.status,headers});
}
const settings = env => env.SETTINGS.get(env.SETTINGS.idFromName('configuration'));
async function asset(env,url,path) {
  // Only approved pathnames cross the binding. Never forward visitor headers or query strings.
  return env.ASSETS.fetch(new Request(new URL(path,url.origin)));
}
async function route(request,env,url,admin,authorize) {
  if (admin) {
    if (!await authorize(request,env)) return failure('需要通过 Cloudflare Access 的管理员身份验证。',403);
    if (url.pathname==='/admin/api/settings') {
      const defaults=defaultEndpoints(url.origin,env);
      if (request.method==='GET') return withEndpointDefaults(await settings(env).fetch('https://config.internal/admin'),defaults);
      if (request.method!=='PUT') return failure('请求方法不支持',405);
      if (request.headers.get('Origin')!==url.origin) return failure('请求来源无效',403);
      if (request.headers.get('Content-Type')?.split(';')[0]!=='application/json') return failure('需要 JSON 配置',415);
      let config;
      try { config=await readSettingsBody(request,defaults); } catch { return failure('配置无效，请核对服务地址、题库格式和大小。',400); }
      const saved=await settings(env).fetch('https://config.internal/admin',{method:'PUT',body:JSON.stringify(config)});
      return withEndpointDefaults(saved,defaults);
    }
    if (request.method==='GET' && privateAssets.has(url.pathname))
      return asset(env,url,url.pathname.endsWith('.js')?'/admin/app.js':'/admin/index.html');
    return failure('未找到页面',404);
  }
  if (env.ADMIN_HOST && url.host===env.ADMIN_HOST.toLowerCase() && url.host!==env.PUBLIC_HOST?.toLowerCase()) {
    if (request.method==='GET' && url.pathname==='/') return Response.redirect(new URL('/admin/',url),302);
    if (request.method==='GET' && ['/vendor/lucide.js','/site.css'].includes(url.pathname))
      return asset(env,url,url.pathname);
    return failure('未找到管理资源',404);
  }
  if (request.method!=='GET' && request.method!=='HEAD') return failure('公开站点仅提供只读资源',405);
  const trace=/^\/modeltrace\/([a-f0-9]{40})\/(worker\.js|challenge-browser\.js|fingerprint-core\.js|unified_bank\.json)$/.exec(url.pathname);
  if (trace) {
    const version=await (await asset(env,url,'/modeltrace/version.json')).json();
    return version.commit===trace[1]?asset(env,url,'/modeltrace/'+trace[2]):failure('快照已更新，请刷新页面。',404);
  }
  if (url.pathname==='/api/catalog') {
    const catalog=await settings(env).fetch('https://config.internal/public');
    return withEndpointDefaults(catalog,defaultEndpoints(url.origin,env),true);
  }
  const bank=/^\/data\/([a-z0-9-]+)\.json$/.exec(url.pathname);
  if (bank && Object.hasOwn(banks,bank[1])) {
    const config=await (await settings(env).fetch('https://config.internal/public')).json();
    if (config.banks.includes(bank[1])) return asset(env,url,url.pathname);
  }
  if (publicAssets.has(url.pathname)) return asset(env,url,url.pathname==='/'?'/index.html':url.pathname);
  return failure('未找到页面',404);
}
export function handler(authorize=isAdmin) {
  return {async fetch(request,env) {
    const url=new URL(request.url);
    const admin=url.pathname==='/admin' || url.pathname.startsWith('/admin/');
    try {
      const response=await route(request,env,url,admin,authorize);
      return secure(request.method==='HEAD'?new Response(null,{status:response.status,headers:response.headers}):response,admin,url.origin,env.MODELLENS_PREVIEW_PORT,url.pathname);
    } catch { return secure(failure('服务暂时不可用',503),admin,url.origin,env.MODELLENS_PREVIEW_PORT); }
  }};
}
export default handler();
