import {access, mkdir, readFile, writeFile, copyFile, readdir, lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {gunzipSync, zstdDecompressSync} from 'node:zlib';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {extract} from 'tar-stream';
import {build} from 'esbuild';
import {banks,dubiasReview} from './catalog.mjs';
import {parseBankMarkdown} from './bank-markdown.mjs';
import {parseBenchmark} from './benchmark.mjs';
import seed from '../resources/seed.json' with {type:'json'};

const root=fileURLToPath(new URL('../',import.meta.url));
const out=join(root,'.cloud-dist');
const source=path=>join(root,path);
const bytes=path=>readFile(source(path));
const hash=(data,algorithm='sha256',encoding='hex')=>createHash(algorithm).update(data).digest(encoding);
let active='seed';
try {
  await access(source('.resource-cache/current.json'));
  active=execFileSync('python',['-m','resources.update','active'],{cwd:root,encoding:'utf8'}).trim();
} catch(e) {if(e.code!=='ENOENT' || e.syscall!=='access') throw e;}
if (active!=='seed' && !/^[a-f0-9]{64}$/.test(active)) throw Error('Invalid resource snapshot');
const resourceRoot=active==='seed'?root:source('.resource-cache/'+active);
const lock=active==='seed'?seed:JSON.parse(await readFile(join(resourceRoot,'manifest.json')));
if (lock.schema!==1 || !/^[a-f0-9]{40}$/.test(lock.traceCommit) ||
    Object.keys(lock.files).sort().join()!==Object.keys(seed.files).sort().join()) throw Error('Invalid resource manifest');
const resourceBytes=new Map();
for (const [name,digest] of Object.entries(lock.files)) {
  const data=await readFile(join(resourceRoot,name));
  if (hash(data)!==digest) throw Error('Resource checksum mismatch: '+name);
  resourceBytes.set(name,data);
}
async function output(path,data) {await writeFile(join(out,path),data);}
for (const path of ['admin','vendor','data/fingerprint','modeltrace']) await mkdir(join(out,path),{recursive:true});
for (const [from,to] of [
  ['cloud/public.html','index.html'],['cloud/admin.html','admin/index.html'],
  ['cloud/vendor/lucide.min.js','vendor/lucide.js'],['cloud/browser/report-ui.js','report-ui.js'],
  ['cloud/browser/evidence.js','report-core.js'],['cloud/browser/provider-reports.js','report-providers.js']
]) await copyFile(source(from),join(out,to));
await output('site.css',Buffer.concat([await bytes('cloud/base.css'),await bytes('cloud/site.css')]));
const notices=(await Promise.all(['cloud/vendor/lucide-LICENSE','node_modules/strip-ansi/license','node_modules/ansi-regex/license',
  'node_modules/eventsource-parser/LICENSE','cloud/data/models-dev-LICENSE','resources/assets/gsm8k-LICENSE','resources/assets/mgsm-zh-LICENSE'].map(bytes))).join('\n\n');
for (const [id,{file,format,title,credit:author,url}] of Object.entries(banks)) {
  const data=format==='markdown'?await bytes(file):resourceBytes.get(file);
  const digest=lock.files[file];
  const outputPath='data/'+id+'.json';
  if (format==='markdown') {
    const text=data.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
    const bank=parseBankMarkdown(text);
    if (bank.title!==title) throw Error('Bank title does not match the catalog: '+id);
    await output(outputPath,JSON.stringify({...bank,author,revision:hash(text)}));
    continue;
  }
  if (hash(data)!==digest) throw Error('Benchmark checksum mismatch: '+id);
  const items=parseBenchmark(id,format,data.toString('utf8'));
  await output(outputPath,JSON.stringify({title,author,url,revision:digest,items}));
}

// The build reads only the redistributable seed archive or a verified public npm release.
let archive=await bytes('resources/assets/lmfpd-data.tgz');
let sri='sha512-YrawZwtoAPITC5yzEVXy1dFY97gjYk9rzLbzqF4YdDIK9QXRtqoZrvSpj0Q6VbVUmYe7fyNA5rw6OfFKnoDZDg==';
if (process.env.MODELLENS_REFERENCE==='latest' || process.argv.includes('--latest')) {
  const meta=await fetch('https://registry.npmjs.org/lmfpd-data/latest',{redirect:'error',signal:AbortSignal.timeout(20000)});
  if (!meta.ok) throw Error('Reference registry unavailable');
  const {dist}=await meta.json();
  if (!/^https:\/\/registry\.npmjs\.org\/lmfpd-data\/-\/[\w.-]+\.tgz$/.test(dist.tarball)) throw Error('Unexpected reference source');
  const res=await fetch(dist.tarball,{redirect:'error',signal:AbortSignal.timeout(300000)});
  if (!res.ok) throw Error('Reference archive unavailable');
  const chunks=[]; let size=0;
  for await (const chunk of res.body) {
    size+=chunk.byteLength;
    if (size>40_000_000) throw Error('Reference archive too large');
    chunks.push(chunk);
  }
  archive=Buffer.concat(chunks,size); sri=dist.integrity;
}
if (archive.length>40_000_000 || 'sha512-'+hash(archive,'sha512','base64')!==sri) throw Error('Fingerprint integrity mismatch');
const files=new Map();
const unpack=extract();
unpack.on('entry',(header,stream,next)=>{
  const chunks=[];
  stream.on('data',c=>chunks.push(c));
  stream.on('end',()=>{if (header.type==='file') files.set(header.name,Buffer.concat(chunks)); next();});
  stream.on('error',err=>unpack.destroy(err));
});
await pipeline(Readable.from([gunzipSync(archive,{maxOutputLength:64_000_000})]),unpack);
if (!files.has('package/LICENSE')) throw Error('Missing reference license');
const traceDir='resources/assets/modeltrace/';
for (const name of ['challenge-browser.js','fingerprint-core.js','unified_bank.json']) {
  await output('modeltrace/'+name,resourceBytes.get(traceDir+name));
}
await output('modeltrace/worker.js',await bytes('cloud/browser/trace-worker.js'));
await output('modeltrace/version.json',JSON.stringify({commit:lock.traceCommit,bankHash:lock.files[traceDir+'unified_bank.json']}));
const sdkDir='resources/assets/dubias-sdk/', sdkFile=join(resourceRoot,sdkDir,'index.mjs');
const sdkHash=lock.files[sdkDir+'index.mjs'], sdk='lmfpd-sdk@'+JSON.parse(resourceBytes.get(sdkDir+'package.json')).version;
await output('licenses.txt',notices+'\n\nModelTrace\n'+resourceBytes.get(traceDir+'LICENSE')+'\n\n'+sdk+'\n'+resourceBytes.get(sdkDir+'LICENSE')+'\n\nlmfpd-data\n'+files.get('package/LICENSE').toString());
const manifest=files.get('package/bundle.json'), bank=JSON.parse(manifest);
const dataPackage=JSON.parse(files.get('package/package.json'));
if (dataPackage.name!=='lmfpd-data' || typeof dataPackage.version!=='string' || !dataPackage.version) throw Error('Invalid fingerprint data package');
const dataVersion=dataPackage.version;
if (bank.schema!=='lmfpd-data-v1' || bank.detector_schema!=='shared-detector-v2') throw Error('Unsupported fingerprint schema');
const spec=bank.files['shared_detector.bin'];
const compressed=Buffer.concat(spec.parts.map(part=>files.get('package/chunks/'+part)));
const detector=zstdDecompressSync(compressed,{maxOutputLength:64_000_000});
if (compressed.length!==spec.bytes || hash(detector)!==spec.sha256) throw Error('Fingerprint checksum mismatch');
await output('data/fingerprint/unified_bank.json',manifest);
await output('data/fingerprint/shared_detector.bin',detector);
await output('data/fingerprint/version.json',JSON.stringify({id:hash(manifest),detectorHash:spec.sha256,builtAt:bank.built_at,
  sdk,sdkHash,dataVersion,models:bank.models.map(m=>m.id)}));
const bridge=source('resources/fp_bridge.mjs'), dataset=join(out,'data/fingerprint');
const holds=JSON.parse(await bytes('tests/modeltrace-controls.json')).map(c=>({model:c.dubias,outputs:c.outputs}));
execFileSync(process.execPath,['--permission','--no-addons',...[bridge,sdkFile,dataset].map(p=>'--allow-fs-read='+p),bridge,sdkFile],{
  input:JSON.stringify({action:'validate',snapshot:dataset,holds}),timeout:55000,
  env:Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','systemroot','windir','temp','tmp'].includes(k.toLowerCase())))
});

const bundle=(entry,name,options={})=>build({entryPoints:[source('cloud/browser/'+entry)],outfile:join(out,name),
  bundle:true,minify:true,format:'esm',platform:'browser',target:'es2022',legalComments:'inline',...options});
await bundle('public.js','public.js',{plugins:[{name:'snapshot-estimates',setup(b){
  b.onResolve({filter:/\/data\/(model-prices|bazaar-estimate|cctest-estimate)\.json$/},args=>({path:join(resourceRoot,'cloud/data',args.path.split('/').at(-1))}));
}}]});
await bundle('admin.js','admin/app.js');
const shim=source('cloud/browser/fp-platform.js');
await bundle('fingerprint.js','fingerprint.js',{alias:{'lmfpd-sdk':sdkFile,...Object.fromEntries(['util','crypto','os','path','fs/promises'].map(m=>['node:'+m,shim]))},
  define:{__SDK_HASH__:JSON.stringify(sdkHash)}});
const allowed=new Set(['index.html','admin/index.html','admin/app.js','vendor/lucide.js','site.css','public.js','report-core.js','report-providers.js',
  'report-ui.js','licenses.txt',...Object.keys(banks).map(id=>'data/'+id+'.json'),'fingerprint.js','data/fingerprint/unified_bank.json',
  'data/fingerprint/shared_detector.bin','data/fingerprint/version.json','data/resources.json',
  ...['worker.js','fingerprint-core.js','challenge-browser.js','unified_bank.json','version.json'].map(n=>'modeltrace/'+n)]);
const priceName='cloud/data/model-prices.json';
const rates=JSON.parse(resourceBytes.get(priceName)).rates;
const revisions={...lock.files,[priceName]:hash(JSON.stringify(rates)),dubias:hash(manifest),dubiasDetector:spec.sha256,dubiasDataVersion:dataVersion};
const id=hash(JSON.stringify(Object.entries(revisions).sort(([a],[b])=>a.localeCompare(b,'en'))));
await output('data/resources.json',JSON.stringify({schema:1,id,traceCommit:lock.traceCommit,files:lock.files,dubias:hash(manifest),
  fingerprints:{dubias:{methods:['fingerprint'],modes:[dubiasReview.mode],sdk,sdkHash,dataVersion,bankHash:hash(manifest),detectorHash:spec.sha256},
    modeltrace:{methods:['modeltrace'],commit:lock.traceCommit,bankHash:lock.files[traceDir+'unified_bank.json']}}}));
async function checkInventory(dir='') {
  for (const entry of await readdir(join(out,dir),{withFileTypes:true})) {
    const path=(dir?dir+'/':'')+entry.name;
    if (entry.isDirectory() && [...allowed].some(name=>name.startsWith(path+'/'))) await checkInventory(path);
    else if (!entry.isFile() || !allowed.delete(path)) throw Error('Unexpected deployment asset: '+path);
  }
}
if ((await lstat(out)).isSymbolicLink()) throw Error('Unexpected deployment directory');
await checkInventory();
if (allowed.size) throw Error('Incomplete deployment assets: '+[...allowed].join(', '));
console.log('Built public tests, protected admin assets, benchmarks and verified fingerprint '+hash(manifest).slice(0,12));
