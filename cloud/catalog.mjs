export const checks = {
  reasoning: '题库作答', cache: '缓存命中', rewrite: '提示词改写迹象',
  performance: '可用性与延迟', fingerprint: 'Dubias/Fingerpoint', modeltrace:'ModelTrace',
  bazaar: 'BazaarLink Probe', cctest: 'CCTest', testllm:'TestLLM'
};
export const dubiasReview={mode:'fingerpoint',label:'多轮复核（Fingerpoint）',rounds:3,samplesPerRound:3};
export const fingerprintMethods={
  fingerprint:`用 ${checks.fingerprint} 指纹库进行 ${dubiasReview.rounds} 轮复核，每轮采样 ${dubiasReview.samplesPerRound} 次，用末轮首选候选核对所填型号。`,
  modeltrace:'浏览器直连模型，采集 3 份有效数字序列，用 ModelTrace 自己的指纹库判断是否接受归因。'
};
// In older catalogs either switch could publish the same Dubias engine.
export function mergeDubiasChecks(ids) {
  if (!Array.isArray(ids) || !ids.includes('fingerpoint')) return ids;
  return [...new Set(ids.map(id=>id==='fingerpoint'?'fingerprint':id))];
}
export const banks = {
  gsm8k: {
    title:'GSM8K', purpose:'用英文数学应用题检验多步算术推理。', credit:'OpenAI · MIT',
    file:'resources/assets/gsm8k/test.jsonl', format:'jsonl', url:'https://github.com/openai/grade-school-math'
  },
  'mgsm-zh': {
    title:'MGSM 中文', purpose:'用中文数学应用题检验题意理解和多步计算。', credit:'Google Research · CC BY 4.0',
    file:'resources/assets/mgsm-zh.tsv', format:'tsv', url:'https://github.com/google-research/url-nlp/tree/main/mgsm'
  },
  'reasoning-18': {
    title:'18 道推理题', purpose:'从 18 道选择、数值和逻辑推理题中抽题，按参考答案判分。',
    credit:'站主选编 · SimpleBench、CMIMC 2025、BBEH', file:'cloud/banks/reasoning-18.md', format:'markdown', since:3
  },
  starter: {
    title:'基础推理样题', purpose:'用 6 道中文样题检验基础算术、概率和逻辑。',
    credit:'ModelLens · 中文基础推理', file:'cloud/banks/starter.md', format:'markdown', since:3
  }
};
export const sources = {
  bazaar: {name:'BazaarLink Probe', origin:'https://bazaarlink.ai', path:'/api/probe/run', platformKey:false, requiresModelKey:true},
  cctest: {name:'CCTest', origin:'https://cctest.ai', path:'/api/v1/check'},
  testllm: {name:'TestLLM', origin:'https://testllm.ai', path:'/api/detect', platformKey:false, requiresModelKey:true},
  modeltrace: {name:'ModelTrace', execution:'browser'}
};
export const hostedIds=Object.keys(sources).filter(id=>sources[id].preview);
export const testllmModes={
  standard:{label:'标准检测',purpose:'比对协议指纹和响应行为，检查模型身份。'},
  source:{label:'来源检测',purpose:'识别 Claude 中转背后的 Anthropic、Bedrock 或 Vertex 渠道。',claudeOnly:true},
  iq:{label:'智商检测',purpose:'用平台的推理题检查作答表现和耗时。'},
  cache:{label:'缓存率检测',purpose:'通过多轮请求测量请求命中率和 token 命中率。'},
  think:{label:'思考与签名检测',purpose:'检查 Claude 响应中是否包含思考内容及签名。',claudeOnly:true}
};
export function testllmModeIds(protocol) {
  if (!['chat','messages'].includes(protocol)) return [];
  return Object.keys(testllmModes).filter(id=>protocol==='messages' || !testllmModes[id].claudeOnly);
}
export function protocolIssue(id,protocol) {
  if (id==='cctest' && protocol!=='messages') return 'CCTest 需要 Anthropic Messages 协议。';
  if (id==='testllm' && !testllmModeIds(protocol).length) return 'TestLLM 支持 GPT 的 OpenAI Chat 和 Claude 的 Anthropic Messages 协议。';
  return '';
}
const browserPreviewPort=globalThis.document?.documentElement.dataset.previewPort;
export function isLocalPreview(origin,previewPort=browserPreviewPort) {
  const match=/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/.exec(origin);
  return !!match && ['8787','8788',String(previewPort)].includes(match[1]);
}
export const initial = {revision:0, checks:Object.keys(checks).filter(id=>id!=='cctest'), banks:Object.keys(banks), custom:null, published:false,endpoints:{}};

function hostedBase(value) {
  const error='检测服务地址须为独立的 HTTPS 基础地址，且不含凭据、查询参数或片段。';
  if (typeof value!=='string' || value.length>2048 || !/^https:\/\//i.test(value) || /[?#\\\s]/.test(value)) throw Error(error);
  let url;
  try {url=new URL(value);} catch {throw Error(error);}
  const host=url.hostname.toLowerCase().replace(/\.$/,'');
  if (url.username || url.password || ['localhost','0.0.0.0','[::]','[::1]'].includes(host) ||
      host.endsWith('.localhost') || host.startsWith('127.') || host.startsWith('[::ffff:'))
    throw Error(error);
  return url.href.replace(/\/+$/,'');
}
export function sourceBase(id,configured,siteOrigin) {
  const source=sources[id];
  if (source.execution==='browser') return '';
  if (source.origin) return source.origin===siteOrigin?'':source.origin;
  if ((!configured || configured===source.preview) && isLocalPreview(siteOrigin)) return source.preview;
  if (!configured) return '';
  const base=hostedBase(configured);
  return new URL(base).origin===siteOrigin?'':base;
}

export function defaultEndpoints(origin,env={}) {
  const endpoints={};
  for (const id of hostedIds) {
    if (isLocalPreview(origin,env.MODELLENS_PREVIEW_PORT)) {
      endpoints[id]=sources[id].preview;
      continue;
    }
    const configured=env[sources[id].baseVariable];
    if (!configured) continue;
    try {
      const base=sourceBase(id,configured,origin);
      if (base) endpoints[id]=base;
    } catch {
      // A malformed deployment default must still allow the administrator to set a valid override.
    }
  }
  return endpoints;
}

function plain(obj, fields) {
  return obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).every(key=>fields.includes(key));
}
function selection(values, options) {
  if (!Array.isArray(values) || values.length>Object.keys(options).length ||
      values.some(value=>typeof value!=='string' || !Object.hasOwn(options,value))) throw Error('检测项或题库无效');
  return [...new Set(values)];
}
function label(value,max=Infinity) {
  if (typeof value!=='string' || !value.trim() || value.length>max) throw Error('题库文本缺失或过长');
  return value.trim();
}
export function validateBank(value) {
  if (!plain(value,['title','items']) || !Array.isArray(value.items) || !value.items.length || value.items.length>200)
    throw Error('题库需包含 title 和 1 至 200 道 items');
  const ids=new Set();
  return {title:label(value.title,100),items:value.items.map(q=>{
    if (!plain(q,['id','text','answer']) || typeof q.id!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(q.id) || ids.has(q.id))
      throw Error('题号必须有效且唯一');
    ids.add(q.id);
    return {id:q.id,text:label(q.text),answer:label(q.answer,1000)};
  })};
}
export function withoutLegacyEvalScope(value) {
  if (!Array.isArray(value?.checks)) return value;
  const updated={...value,checks:value.checks.filter(id=>id!=='evalscope')};
  if (['evalscope','modeltrace'].some(id=>Object.hasOwn(value.endpoints ?? {},id))) {
    updated.endpoints={...value.endpoints};
    delete updated.endpoints.evalscope;
    delete updated.endpoints.modeltrace;
  }
  return updated;
}
export function validateSettings(value,defaults={}) {
  if (!plain(value,['revision','checks','banks','custom','published','endpoints']) || !Number.isSafeInteger(value.revision) ||
      value.revision<0 || typeof value.published!=='boolean') throw Error('配置格式无效');
  const custom=value.custom===null ? null : validateBank(value.custom);
  if (value.published && !custom) throw Error('请先填写要发布的题库');
  const endpoints={};
  if (value.endpoints!==undefined) {
    if (!plain(value.endpoints,hostedIds)) throw Error('检测服务配置无效');
    for (const [id,base] of Object.entries(value.endpoints)) {
      if (base==='' || (defaults[id] && typeof base==='string' && base.replace(/\/+$/,'')===defaults[id])) continue;
      const normalized=hostedBase(base);
      if (normalized!==defaults[id]) endpoints[id]=normalized;
    }
  }
  return {revision:value.revision,checks:selection(mergeDubiasChecks(value.checks),checks),banks:selection(value.banks,banks),custom,published:value.published,endpoints};
}
export function publicSettings(config) {
  const endpoints=Object.fromEntries(hostedIds.filter(id=>config.checks.includes(id) && config.endpoints?.[id])
    .map(id=>[id,hostedBase(config.endpoints[id])]));
  return {revision:config.revision,checks:config.checks,banks:config.banks,custom:config.published?config.custom:null,endpoints};
}
