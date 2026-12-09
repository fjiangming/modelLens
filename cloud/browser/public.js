import {banks,checks,fingerprintMethods,mergeDubiasChecks,protocolIssue,sourceBase,sources,testllmModeIds,testllmModes} from '../catalog.mjs';
import {execute,planChecks} from './diagnostics.js';
import {destination,vault} from './privacy.js';
import {draw,sampling} from './sampling.js';
import {estimateUsage} from './usage.js';
import {renderCost,renderUsage} from './usage-view.js';
import {$,bindSecretToggles,checked,checkbox,checkOptions,download,h,icons,initTheme,loadJSON,message,resetSecrets} from './ui.js';

const descriptions={reasoning:'公开题库逐题作答、按参考答案判分',cache:'原样、改头、改尾分别预热和复读',
  rewrite:'观察固定输出差异，无法据此确认隐藏提示词',performance:'用短提示测量成功率、首文本和完整响应耗时',
  ...fingerprintMethods,bazaar:'第三方渠道与协议探针',cctest:'第三方 Claude 渠道归因',
  testllm:'检测 Claude 或 GPT 中转模型的协议指纹、推理表现或缓存率'};
const roundPurposes={
  cache:'缓存检测每轮比较原样、改头、改尾三组，每组先预热再复读，每轮最多 6 次请求。重点比较缓存稳定性时可选 10 至 12 轮。',
  rewrite:'改写检测每轮核对一份指定输出，按轮次依次检验 JSON、中文回执和多行文本。',
  performance:'延迟检测每轮发送一次短提示，记录首个可见文本与完整响应的耗时，多轮结果用于观察耗时波动。'
};
const historyKey='modellens.public.reports.v1';
let catalog, scope='', active, current, activeBankId='';
let reports=[];
try {reports=JSON.parse(localStorage.getItem(historyKey)||'[]'); if (!Array.isArray(reports)) reports=[];} catch {reports=[];}
const keyStore=()=>vault(localStorage);
const saved=(key)=>{try {return keyStore().read(key);} catch {return '';}};
function rememberKey(dest,key,remember) {
  try {keyStore().set(dest,key,remember);}
  catch {if (remember) throw Error('此浏览器禁止站点存储，取消记住密钥即可继续检测。');}
}
const sourceIds=Object.keys(sources).filter(id=>sources[id].execution!=='browser');
const now=()=>Date.now()/1000;
const selected=()=>checked('checks');
const bankIds=()=>catalog?[...catalog.banks,...(catalog.custom?['custom']:[])]:[];
function bankName(id) {
  if (id!=='custom') return banks[id].title;
  const title=catalog.custom.title;
  return catalog.banks.some(key=>banks[key].title===title)?title+'（站点自建）':title;
}
const bankRequests=new Map();
function bankData(id) {
  if (id==='custom') return Promise.resolve({...catalog.custom,title:bankName(id),revision:'site-'+catalog.revision});
  if (!bankRequests.has(id)) {
    bankRequests.set(id,loadJSON('/data/'+id+'.json',{credentials:'omit'}).catch(error=>{
      bankRequests.delete(id); throw error;
    }));
  }
  return bankRequests.get(id);
}
const loadPacks=ids=>Promise.all(ids.map(async id=>[id,await bankData(id)]));
const bases={};
const submissionURL=id=>bases[id]+sources[id].path;
const platformScope=id=>'source:'+submissionURL(id);
const unavailable={}, preferred=new Set();
const preferredModes=new Set(['standard']);
const selectedModes=()=>checked('testllm-modes');

function syncNavCounts() {
  if ($('nav-bank-count')) $('nav-bank-count').textContent=bankIds().length?String(bankIds().length):'';
  if ($('nav-report-count')) $('nav-report-count').textContent=reports.length?String(reports.length):'';
}

function applyProtocol() {
  const proto=$('protocol').value;
  $('base').placeholder=proto==='messages'?'https://api.anthropic.com/v1':'https://api.example.com/v1';
  for (const input of $('checks').querySelectorAll('input[data-group="checks"]')) {
    const id=input.value, reason=unavailable[id] || protocolIssue(id,proto);
    input.disabled=!!reason;
    input.checked=!reason && preferred.has(id);
    $('checks-'+id+'-hint').textContent=reason || descriptions[id];
  }
  const choices=$('testllm-choices');
  if (choices) choices.innerHTML=testllmModeIds(proto).map(id=>
    checkbox('testllm-modes',id,testllmModes[id].label,preferredModes.has(id),testllmModes[id].purpose)).join('');
}

let estimateVersion=0;
async function refreshEstimate() {
  const version=++estimateVersion;
  const options={stages:selected(),rounds:$('rounds').valueAsNumber,blocks:Number($('cache-blocks').value),testllmModes:selectedModes()};
  if (options.stages.includes('reasoning')) {
    const ids=checked('banks'), limit=$('limit'), seed=$('seed');
    if (!ids.length) options.questionIssue='请选择至少一个题库。';
    else if (!limit.validity.valid || !seed.validity.valid) options.questionIssue='请填写有效的抽题数和种子。';
    else {
      options.questionIssue='正在读取所选题库。';
      renderUsage(estimateUsage(options));
      const size=limit.valueAsNumber, randomSeed=seed.valueAsNumber;
      try {
        const packs=await loadPacks(ids);
        if (version!==estimateVersion) return;
        options.questions=draw(packs,size,randomSeed);
      } catch {options.questionIssue='题库读取失败，请刷新后重试。';}
    }
  }
  if (version===estimateVersion) renderUsage(estimateUsage(options));
}

function page() {
  const requested=location.hash.slice(1);
  const id=['test','banks','reports'].includes(requested)?requested:'test';
  for (const section of document.querySelectorAll('[data-page]')) section.hidden=section.id!==id;
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav===id) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
  }
  if (id==='banks' && !activeBankId && bankIds().length) openBank(bankIds()[0]);
  if (id==='reports') {
    if ((!current || !reports.some(r=>r.id===current.id)) && reports.length) showReport(reports[0]);
    else renderHistory();
  }
}

function recipients() {
  const ids=selected(), base=$('base').value.trim();
  let next='', hint='尚未填写有效地址';
  try {next=$('protocol').value+':'+destination(base,$('protocol').value,location.origin,ids.length>0 && ids.every(id=>!sourceIds.includes(id)));}
  catch (e) {if (base) hint=e.message;}
  if (scope!==next) {
    scope=next;
    $('model-key').value=saved(scope); $('remember').checked=!!$('model-key').value;
    resetSecrets();
    for (const input of document.querySelectorAll('[data-consent]')) input.checked=false;
  }
  $('model-key').disabled=!scope;
  const needsModelKey=ids.some(id=>sources[id]?.requiresModelKey);
  $('model-key').required=needsModelKey;
  $('model-key').placeholder=needsModelKey?'请输入待测模型服务的 API 密钥':'免密端点可留空';
  $('remember').disabled=!scope;
  $('modern-field').hidden=$('protocol').value!=='chat';
  $('recipient').textContent=scope?scope.slice(scope.indexOf(':')+1):hint;
  $('bank-fields').hidden=!ids.includes('reasoning');
  $('cache-fields').hidden=$('cache-fields').disabled=!ids.includes('cache');
  const roundChecks=ids.filter(id=>Object.hasOwn(roundPurposes,id));
  $('round-field').hidden=!roundChecks.length;
  $('round-card').hidden=$('round-field').hidden && $('cache-fields').hidden;
  $('round-hint').textContent=roundChecks.map(id=>roundPurposes[id]).join('\n');
  $('limit').disabled=$('seed').disabled=$('bank-fields').hidden;
  $('rounds').disabled=$('round-field').hidden;
  $('sampling').hidden=$('bank-fields').hidden && $('round-field').hidden;
  $('third-list').textContent=ids.filter(id=>sourceIds.includes(id)).map(id=>sources[id].name+' · '+submissionURL(id)).join('\n') || '未选择';
  for (const id of sourceIds) {
    const row=$('third-'+id);
    if (!row) continue;
    const enabled=ids.includes(id);
    if (enabled===row.hidden) {
      row.hidden=!enabled;
      $('consent-'+id).checked=false;
      const token=$('token-'+id);
      if (token) {
        token.value=enabled?saved(platformScope(id)):'';
        token.type='password';
        $('remember-'+id).checked=enabled && !!token.value;
      }
    }
    $('consent-'+id).required=enabled;
    if (id==='cctest') $('token-'+id).required=enabled;
  }
}

async function configure(data) {
  catalog={...data,checks:mergeDubiasChecks(data.checks).filter(id=>Object.hasOwn(checks,id))};
  if (!bankIds().length) unavailable.reasoning='站点尚未发布可用题库。';
  for (const id of catalog.checks.filter(id=>sourceIds.includes(id))) {
    bases[id]=sourceBase(id,catalog.endpoints?.[id],location.origin);
    if (!bases[id]) unavailable[id]='站点尚未配置可用的检测服务地址。';
  }
  for (const id of catalog.checks) preferred.add(id);
  $('checks').innerHTML=checkOptions(catalog.checks,[],descriptions,unavailable);
  $('third-fields').innerHTML=catalog.checks.filter(id=>bases[id]).map(id=>{
    const source=sources[id];
    const auth=source.platformKey===false?'':
      '<div class="sampling-field"><label for="token-'+id+'">'+h(source.name)+' 平台密钥</label>'+
      '<div class="secret-input"><input id="token-'+id+'" data-platform-key type="password" maxlength="4096" autocomplete="new-password">'+
      '<button type="button" class="secret-toggle" data-secret-for="token-'+id+'" aria-label="显示或隐藏平台密钥" title="显示或隐藏平台密钥"><i data-lucide="eye" aria-hidden="true"></i></button></div></div>'+
      '<label class="field-option"><input id="remember-'+id+'" type="checkbox"><span>在此浏览器记住该平台密钥</span></label>';
    const options=id==='testllm'?'<fieldset class="check-group"><legend>TestLLM 检测模式（可多选）</legend>'+
      '<div id="testllm-choices" class="pill-options"></div></fieldset>'+
      '<p id="testllm-task-count" aria-live="polite"></p><p>持有分享链接的人可以查看对应的 TestLLM 报告。</p>':
      id==='bazaar'?'<p>Probe 使用上方的待测模型密钥。浏览器遇到跨域限制时，可前往 <a href="https://bazaarlink.ai/probe" target="_blank" rel="noopener noreferrer">BazaarLink 官网检测</a>。</p>':'';
    return '<section id="third-'+id+'" class="callout notice-warn" hidden>'+options+auth+
      '<label class="field-option"><input type="checkbox" data-consent id="consent-'+id+'"><span>本次授权 '+h(source.name)+' 接收模型地址、型号和填写的模型密钥。<small>'+h(submissionURL(id))+'</small></span></label></section>';
  }).join('');
  applyProtocol();
  const choices=$('testllm-choices');
  if (choices) choices.onchange=event=>{
    const input=event.target;
    if (input.checked) preferredModes.add(input.value); else preferredModes.delete(input.value);
    $('consent-testllm').checked=false;
    updateSelection();
  };
  $('bank-choices').innerHTML=bankIds().map(id=>{
    const isSelected=id!=='custom' || catalog.banks.length===0;
    const purpose=id==='custom'?'用站点自建题目检验指定任务的作答是否符合参考答案。':banks[id].purpose;
    return checkbox('banks',id,bankName(id),isSelected,purpose);
  }).join('');
  const ids=bankIds();
  if (ids.length) {
    const cards=ids.map(id=>{
      const purpose=id==='custom'?'用站点自建题目检验指定任务的作答是否符合参考答案。':banks[id].purpose;
      const credit=id==='custom'?'站点公开题库':banks[id].credit;
      return '<article class="bank-card" data-bank-card="'+id+'"><div class="bank-head"><div><b>'+h(bankName(id))+'</b><p>'+h(purpose)+
        '</p><p class="bank-meta">'+h(credit)+'</p></div><button type="button" class="ml-btn" data-bank="'+id+'">查看题目</button></div></article>';
    }).join('');
    const panels=ids.map(id=>'<div class="bank-items" id="entries-'+id+'" hidden></div>').join('');
    $('bank-directory').innerHTML='<div class="banks-master-detail"><div class="bank-master-rail">'+cards+
      '</div><div class="bank-detail-stage" id="bank-detail-stage">'+panels+
      '<p class="empty-state" id="bank-placeholder"><i data-lucide="book-open" aria-hidden="true"></i>请在左侧选择一个公开题库查看题目与参考答案。</p></div></div>';
  } else {
    $('bank-directory').innerHTML='<p class="empty-state"><i data-lucide="inbox" aria-hidden="true"></i>暂无公开题库。</p>';
  }
  $('run-fields').disabled=false;
  syncNavCounts();
  updateSelection(); icons();
  if (location.hash==='#banks' && ids.length) openBank(ids[0]);
}

const bankQueries=new Map();
function renderBankList(id,bank,start=0) {
  const query=(bankQueries.get(id) || '').trim().toLowerCase();
  const filtered=query?bank.items.filter(q=>q.id.toLowerCase().includes(query) || q.text.toLowerCase().includes(query) || q.answer.toLowerCase().includes(query)):bank.items;
  const list=$('list-'+id);
  const summary=$('summary-'+id);
  if (!list || !summary) return;
  const end=Math.min(start+20,filtered.length);
  summary.textContent=filtered.length?bank.title+' · 第 '+(start+1)+'–'+end+' 题（共 '+filtered.length+' 题）':bank.title+' · 未找到匹配题目（共 '+bank.items.length+' 题）';
  const items=filtered.slice(start,start+20).map(q=>'<details><summary><code>'+h(q.id)+'</code> '+h(q.text.slice(0,76))+(q.text.length>76?'…':'')+'</summary><pre>'+h(q.text)+'</pre><p class="bank-answer">参考答案　'+h(q.answer)+'</p></details>').join('');
  const pages=Math.max(1,Math.ceil(filtered.length/20)), currentPage=Math.floor(start/20)+1;
  const pagerButtons=[[start-20,'上一页'],[start+20,'下一页']].filter(([offset])=>offset>=0 && offset<filtered.length)
    .map(([offset,label])=>'<button type="button" class="ml-btn ml-btn-sm" data-page-bank="'+id+'" data-offset="'+offset+'">'+label+'</button>').join('');
  const pager=pagerButtons?'<div class="button-row bank-pager"><span class="micro">第 '+currentPage+' / '+pages+' 页</span><div class="button-row">'+pagerButtons+'</div></div>':'';
  list.innerHTML=(items || '<p class="empty-state">没有匹配的题目，请尝试其他关键词。</p>')+pager;
}

async function openBank(id) {
  const container=$('entries-'+id);
  if (!container) return;
  activeBankId=id;
  if ($('bank-placeholder')) $('bank-placeholder').hidden=true;
  for (const card of $('bank-directory').querySelectorAll('[data-bank-card]')) {
    card.classList.toggle('is-active',card.dataset.bankCard===id);
  }
  for (const panel of $('bank-directory').querySelectorAll('.bank-items')) {
    panel.hidden=panel.id!=='entries-'+id;
  }
  try {
    const bank=await bankData(id);
    if (activeBankId!==id) return;
    if (!$('list-'+id)) {
      container.innerHTML='<div class="bank-toolbar"><p id="summary-'+id+'"></p>'+
        '<input type="search" class="bank-search" data-search-bank="'+id+'" placeholder="搜索题号、题干或答案…" aria-label="在 '+h(bank.title)+' 中搜索题目" value="'+h(bankQueries.get(id)||'')+'"></div>'+
        '<div id="list-'+id+'"></div>';
    }
    renderBankList(id,bank,0);
  } catch(err) {message(err.message);}
}

$('bank-directory').onclick=async e=>{
  const pageBtn=e.target.closest('[data-page-bank]');
  if (pageBtn) {
    const id=pageBtn.dataset.pageBank;
    try {renderBankList(id,await bankData(id),Number(pageBtn.dataset.offset||0));} catch(err) {message(err.message);}
    return;
  }
  const id=e.target.closest('[data-bank]')?.dataset.bank || e.target.closest('[data-bank-card]')?.dataset.bankCard;
  if (id) await openBank(id);
};

$('bank-directory').oninput=async e=>{
  const input=e.target.closest('[data-search-bank]');
  if (!input) return;
  const id=input.dataset.searchBank;
  bankQueries.set(id,input.value);
  try {renderBankList(id,await bankData(id),0);} catch {}
};

function persistReports() {
  try {
    while (reports.length>1 && JSON.stringify(reports).length>1800000) reports.pop();
    if (reports.length) localStorage.setItem(historyKey,JSON.stringify(reports));
    else localStorage.removeItem(historyKey);
  } catch {message('浏览器存储空间不足或不可用，请导出当前报告。');}
  syncNavCounts();
}

function storeReport(run) {
  current=run; reports=[run,...reports.filter(r=>r.id!==run.id)].slice(0,12);
  persistReports();
}

function renderHistory() {
  syncNavCounts();
  $('history').innerHTML=reports.length?reports.map(r=>
    '<div class="report-item'+(current?.id===r.id?' is-active':'')+'">'+
    '<button type="button" class="ml-btn report-select" data-report="'+h(r.id)+'">'+h(r.spec.profile.name)+'</button>'+
    RunUI.badge(r.state)+
    '<button type="button" class="icon-btn report-remove" data-remove-report="'+h(r.id)+'" aria-label="移除该记录" title="移除该记录"><i data-lucide="x" aria-hidden="true"></i></button>'+
    '<small>'+h(r.spec.profile.protocol || '')+' · '+h(RunUI.time(r.updated))+'</small></div>'
  ).join(''):'<p class="empty-state"><i data-lucide="file-search" aria-hidden="true"></i>此浏览器暂无检测报告。</p>';
  icons();
}

function showReport(run) {
  current=run;
  $('report').innerHTML=RunUI.renderReport(run,fingerprintMethods);
  renderHistory();
}

function newReport(profile,plan) {
  return {id:'WEB-'+crypto.randomUUID().slice(0,8),created:now(),updated:now(),state:'done',
    spec:{profile,...plan,
      questions:[],banks:[],maxTokens:sampling.maxTokens},results:{},imports:[]};
}

function serialOptions() {
  const stages=selected(), ids=checked('banks');
  if (!scope || !stages.length) throw Error('请填写有效的模型地址并至少选择一项检测。');
  if (stages.includes('reasoning') && !ids.length) throw Error('请至少选择一个题库。');
  const plan=planChecks(stages,bases,$('protocol').value,selectedModes());
  const key=$('model-key').value.trim();
  if (!key && stages.some(id=>sources[id]?.requiresModelKey)) throw Error('所选平台需要待测模型的 API 密钥。');
  for (const id of stages) {
    const issue=unavailable[id] || protocolIssue(id,$('protocol').value);
    if (issue) throw Error(issue);
  }
  const permissions={};
  for (const id of stages.filter(id=>sourceIds.includes(id))) {
    if (!$('consent-'+id).checked) throw Error('请确认本次第三方密钥接收方。');
    permissions[id]={submit:true,forward:true,endpoint:submissionURL(id),token:$('token-'+id)?.value.trim() || ''};
    if (id==='testllm') permissions[id].modes=[...plan.testllm.modes];
    if ($('remember-'+id)) rememberKey(platformScope(id),permissions[id].token,$('remember-'+id).checked);
  }
  rememberKey(scope,key,$('remember').checked);
  const model=$('model').value.trim();
  if (!model) throw Error('请填写模型 ID。');
  const run=newReport({url:$('base').value.trim().replace(/\/+$/,''),name:model,protocol:$('protocol').value,
    model,modernLimits:$('modern').checked},plan);
  Object.assign(run.spec,{rounds:+$('rounds').value,limit:+$('limit').value,seed:+$('seed').value});
  if (stages.includes('cache')) {
    run.spec.blocks=Number($('cache-blocks').value);
    run.spec.cacheSeed=$('cache-seed').value===''?crypto.getRandomValues(new Uint32Array(1))[0]:$('cache-seed').valueAsNumber;
  }
  return {run,key,permissions,ids};
}

const formatElapsed=sec=>String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');

$('run-form').onsubmit=async e=>{
  e.preventDefault(); if (active) return;
  message('');
  let timerId;
  try {
    const {run,key,permissions,ids}=serialOptions();
    active=new AbortController();
    const stagesList=run.spec.stages;
    const totalStages=Math.max(1,stagesList.length);
    const startedAt=Date.now();
    const stageLabel=id=>run.spec.sources.find(s=>s.id===id)?.name || checks[id] || id;
    $('run-fields').disabled=true; $('start').disabled=true; $('stop').hidden=false;
    $('telemetry-dock').classList.add('is-running');
    $('run-monitor').hidden=false; $('run-progress').value=2; $('run-timer').textContent='00:00';
    $('nav-live-dot').hidden=false;
    $('run-steps').innerHTML=stagesList.map(id=>'<li data-step="'+h(id)+'" data-state="wait"><span>'+h(stageLabel(id))+'</span><span class="step-state">排队</span></li>').join('');
    timerId=setInterval(()=>{$('run-timer').textContent=formatElapsed(Math.floor((Date.now()-startedAt)/1000));},1000);

    if (stagesList.includes('reasoning')) {
      $('run-stage-text').textContent='正在载入所选题库…';
      const packs=await loadPacks(ids);
      run.spec.banks=packs.map(([id,bank])=>({id,title:bank.title,revision:bank.revision}));
      run.spec.questions=draw(packs,run.spec.limit,run.spec.seed);
    }
    const result=await execute(run,{key,permissions,signal:active.signal,progress:(id,n,percent)=>{
      const source=run.spec.sources.find(s=>s.id===id);
      const label=stageLabel(id);
      const index=Math.max(0,stagesList.indexOf(id));
      const within=percent!=null?percent/100:Math.min(0.85,n>0?0.45:0.15);
      $('run-progress').value=Math.min(99,Math.max(4,Math.round(((index+within)/totalStages)*100)));
      $('run-stage-text').textContent='阶段 '+(index+1)+' / '+totalStages+' · '+label;
      for (const li of $('run-steps').querySelectorAll('li')) {
        const sid=li.dataset.step, sIdx=stagesList.indexOf(sid), stateEl=li.querySelector('.step-state');
        if (sIdx<index) {li.dataset.state='done'; stateEl.textContent='已完成';}
        else if (sIdx===index) {li.dataset.state='live'; stateEl.textContent=percent!=null?percent+'%':'执行中';}
      }
      $('status').textContent=source && source.execution!=='browser'?
        source.name+(percent==null?' · 正在等待检测服务返回报告':' · 检测进度 '+percent+'%'):
        checks[id]+' · 已发起 '+n+' 次模型直连';
    }});
    $('run-progress').value=100;
    storeReport(result); location.hash='reports'; showReport(result);
    $('status').textContent=result.state==='cancelled'?'已停止等待。已提交给第三方的任务可能继续运行。':'检测已结束。';
  } catch(err) {$('status').textContent=err.message;} finally {
    clearInterval(timerId);
    active=null; $('run-fields').disabled=false; $('start').disabled=!!selectionIssue(); $('stop').hidden=true;
    $('telemetry-dock').classList.remove('is-running');
    $('run-monitor').hidden=true; $('nav-live-dot').hidden=true;
    for (const input of document.querySelectorAll('[data-consent]')) input.checked=false;
  }
};

$('stop').onclick=()=>active?.abort();

$('clear-keys').onclick=()=>{
  if (active) {message('请先停止当前检测，再清除密钥。');return;}
  let cleared=true;
  try {keyStore().clear();} catch {cleared=false;}
  for (const el of [$('model-key'),...document.querySelectorAll('[data-platform-key]')]) el.value='';
  for (const el of [$('remember'),...document.querySelectorAll('[id^=remember-],[data-consent]')]) el.checked=false;
  resetSecrets();
  message(cleared?'已清除当前页面和此浏览器为公开站点记住的检测密钥。':'已清除页面内存中的密钥。浏览器阻止了存储访问，请在浏览器设置中清除此站点的数据。');
};

$('clear-reports').onclick=()=>{
  if (!reports.length || !confirm('清空此浏览器的所有检测报告？')) return;
  localStorage.removeItem(historyKey); reports=[]; current=null; $('report').replaceChildren(); renderHistory(); message('已清空本机记录。');
};

$('history').onclick=e=>{
  const removeId=e.target.closest('[data-remove-report]')?.dataset.removeReport;
  if (removeId) {
    reports=reports.filter(r=>r.id!==removeId);
    persistReports();
    if (current?.id===removeId) {
      current=reports[0] || null;
      if (current) showReport(current);
      else {$('report').replaceChildren(); renderHistory();}
    } else renderHistory();
    return;
  }
  const id=e.target.closest('[data-report]')?.dataset.report || e.target.closest('.report-item')?.querySelector('[data-report]')?.dataset.report;
  const run=reports.find(r=>r.id===id);
  if (run) showReport(run);
};

$('report').onclick=async e=>{
  const jump=e.target.closest('[data-jump-section]')?.dataset.jumpSection;
  if (jump) {
    const target=$('report').querySelector('[data-section="'+jump+'"], [data-jump-target="'+jump+'"]');
    if (target) {
      if (target.tagName==='DETAILS') target.open=true;
      target.scrollIntoView({behavior:'smooth',block:'start'});
    }
    return;
  }
  const act=e.target.closest('[data-act]')?.dataset.act;
  if (!act || !current) return;
  if (act==='expand-all' || act==='collapse-all') {
    const open=act==='expand-all';
    for (const panel of $('report').querySelectorAll('details.evidence-block, details.provider-panel')) panel.open=open;
    return;
  }
  if (act==='export-json') return download(current.id+'.json',JSON.stringify(current,null,2));
  if (act==='export-report') {
    try {
      const target=$('report').cloneNode(true);
      for (const el of target.querySelectorAll('[data-act],button,.report-jump')) el.remove();
      const css=await (await fetch('/site.css',{credentials:'omit'})).text();
      const docTitle=h(current.spec?.profile?.name || '模型')+' · '+h(current.id)+' · ModelLens 检测报告';
      download(current.id+'.html','<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>'+docTitle+'</title><style>'+css+'</style><body class="exported-report"><main class="cloud-main">'+target.innerHTML+'</main></body></html>','text/html');
    } catch(err) {message(err.message);}
  }
};

function bulkSelect(filterFn) {
  for (const input of $('checks').querySelectorAll('input[data-group="checks"]')) {
    if (input.disabled) continue;
    const on=filterFn(input.value);
    input.checked=on;
    if (on) preferred.add(input.value); else preferred.delete(input.value);
  }
  updateSelection();
}
$('select-local').onclick=()=>bulkSelect(id=>!sourceIds.includes(id));
$('select-all').onclick=()=>bulkSelect(()=>true);
$('select-none').onclick=()=>bulkSelect(()=>false);

for (const id of ['model-key','model']) $(id).addEventListener('input',()=>{
  for (const el of document.querySelectorAll('[data-consent]')) el.checked=false;
});

function selectionIssue() {
  const stages=selected();
  if (!stages.length) return $('checks').querySelector('input:enabled')?'请至少选择一项检测。':'当前协议没有可执行的检测项目。';
  if (stages.includes('testllm') && !selectedModes().length) return '请至少选择一种 TestLLM 检测模式。';
  return '';
}

function updateSelection() {
  recipients();
  const issue=selectionIssue();
  $('start').disabled=!!issue;
  $('status').textContent=issue;
  if ($('testllm-task-count')) {
    const count=selectedModes().length;
    $('testllm-task-count').textContent=count?'将依次提交 '+count+' 个任务，模型用量按任务累计。':'请至少勾选一种模式。';
  }
  refreshEstimate();
}

$('model').addEventListener('input',renderCost);
$('base').oninput=()=>{recipients(); renderCost();};
$('protocol').onchange=()=>{
  for (const el of document.querySelectorAll('[data-consent]')) el.checked=false;
  applyProtocol(); updateSelection();
};
$('checks').onchange=e=>{
  if (e.target.dataset.group==='checks') {
    if (e.target.checked) preferred.add(e.target.value); else preferred.delete(e.target.value);
  }
  updateSelection();
};
$('bank-choices').onchange=refreshEstimate;
$('cache-blocks').onchange=refreshEstimate;
for (const id of ['rounds','limit','seed']) $(id).addEventListener('input',refreshEstimate);
window.addEventListener('hashchange',page);
initTheme();
bindSecretToggles();
syncNavCounts();
page(); icons();
loadJSON('/api/catalog',{credentials:'omit'}).then(configure).catch(()=>{$('status').textContent='站点配置读取失败，请刷新重试。';});
