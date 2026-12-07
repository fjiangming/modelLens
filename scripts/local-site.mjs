import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {createLocalJWKSet,exportJWK,generateKeyPair,SignJWT} from 'jose';
import {isAdmin} from '../cloud/access.mjs';
import {handler,SiteSettings} from '../cloud/worker.mjs';

const types={html:'text/html; charset=utf-8',css:'text/css',js:'application/javascript',
  json:'application/json',bin:'application/octet-stream',txt:'text/plain'};

export async function startLocalSite({port=0,simulateAdmin=false}={}) {
  const memory=new Map();
  let pending=Promise.resolve();
  const storage={
    get:key=>memory.get(key),
    put:(key,value)=>memory.set(key,value),
    transaction(fn) {
      const result=pending.then(()=>fn(storage));
      pending=result.catch(()=>{});
      return result;
    }
  };
  const settings=new SiteSettings({storage});
  const {publicKey,privateKey}=await generateKeyPair('RS256');
  const jwks=createLocalJWKSet({keys:[{...await exportJWK(publicKey),kid:'local'}]});
  const app=handler((req,env)=>isAdmin(req,env,()=>jwks));
  let publicHost;
  const env={
    ACCESS_TEAM_DOMAIN:'fixture.cloudflareaccess.com',ACCESS_AUD:'fixture-admin',ADMIN_EMAILS:'owner@example.test',
    SETTINGS:{idFromName:name=>name,get:()=>({fetch:(url,init)=>settings.fetch(new Request(url,init))})},
    ASSETS:{async fetch(request) {
      const path=new URL(request.url).pathname;
      let body=await readFile(new URL('../.cloud-dist'+path,import.meta.url));
      if (simulateAdmin && (path==='/index.html' || path==='/admin/index.html')) {
        body=body.toString('utf8').replace('<html ', '<html data-preview-port="'+env.MODELLENS_PREVIEW_PORT+'" ');
      }
      if (simulateAdmin && path==='/admin/index.html') {
        const notice='<p class="callout">本机模拟后台 · 配置在本次运行期间有效。 '+
          '<a href="http://'+publicHost+'/" target="_blank" rel="noopener noreferrer">打开配套公开页</a></p>';
        body=body.replace('<main class="cloud-main">',match=>match+notice);
      }
      return new Response(body,{headers:{'Content-Type':types[path.split('.').at(-1)]}});
    }}
  };

  function issueAdminToken() {
    return new SignJWT({email:env.ADMIN_EMAILS}).setProtectedHeader({alg:'RS256',kid:'local'})
      .setIssuer('https://'+env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD)
      .setIssuedAt().setSubject('local-admin').setExpirationTime('5m').sign(privateKey);
  }

  const server=createServer(async(req,res)=>{
    try {
      const host=req.headers.host;
      if (host!==publicHost && host!==env.ADMIN_HOST) {
        res.writeHead(403).end();
        return;
      }
      const origin='http://'+host;
      const url=new URL(req.url,origin);
      if (!req.url.startsWith('/') || url.origin!==origin) {
        res.writeHead(400).end();
        return;
      }
      const headers=new Headers(req.headers);
      if (simulateAdmin && host===env.ADMIN_HOST && (url.pathname==='/admin' || url.pathname.startsWith('/admin/'))) {
        if (headers.has('Origin') && headers.get('Origin')!==origin) {
          res.writeHead(403).end();
          return;
        }
        headers.set('Cf-Access-Jwt-Assertion',await issueAdminToken());
      }
      const init={method:req.method,headers};
      if (req.method!=='GET' && req.method!=='HEAD') Object.assign(init,{body:Readable.toWeb(req),duplex:'half'});
      const response=await app.fetch(new Request(url,init),env);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  const boundPort=server.address().port;
  if (simulateAdmin) env.MODELLENS_PREVIEW_PORT=String(boundPort);
  publicHost='127.0.0.1:'+boundPort;
  env.ADMIN_HOST='localhost:'+boundPort;
  return {url:'http://'+publicHost,admin:'http://'+env.ADMIN_HOST,issueAdminToken};
}
