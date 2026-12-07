'use strict';

(() => {
  const {h,icon,icons,show,close,notice,api,formatPrompt} = LensUI;
  const {time,fmt,badge,stages,action,internal,outside,title,sub,stat,raw,facts,table,detail,renderReport} = RunUI;
  const root=document.querySelector('#ml-console-demo'), view=document.querySelector('#view');
  const modes={chat:'Chat Completions',responses:'Responses',messages:'Anthropic Messages'};
  const kinds={cctest:'CCTest API',bazaar:'BazaarLink API',modeltrace:'浏览器直连模型 · 数字序列指纹',webhook:'HTTP JSON',polling:'HTTP 提交与轮询',rule:'本地规则'};
  const nav=[['检测工作区',[['jobs','任务与报告','activity'],['new','发起检测','circle-play']]],
    ['评测资产',[['packs','基准题库','library-big'],['library','我的题库','notebook-pen']]],
    ['工作区设置',[['profiles','模型连接','cable'],['sources','检测来源','network'],['fingerprints','指纹参考库','fingerprint']]]];
  let workspace, run, timer, generation=0, packQuery='', packOffset=0;
  const route=()=>location.hash.slice(1).split('/');
  const refresh=async()=>{
    workspace=await api('/api/workspace');
    workspace.sources=workspace.sources.filter(source=>Object.hasOwn(kinds,source.kind));
  };
  const currentVersion=()=>workspace.versions.find(v=>v.id===workspace.fingerprint.current);
  const empty=(text,glyph='inbox')=>`<div class="empty-state">${icon(glyph)}<span>${h(text)}</span></div>`;
  const buttonIcon=(act,label,glyph,key)=>`<button type="button" class="ml-icon-btn" data-act="${h(act)}" data-key="${h(key)}" aria-label="${h(label)}" title="${h(label)}">${icon(glyph)}</button>`;
  const options=(pairs,value)=>pairs.map(([k,v])=>`<option value="${h(k)}"${k===value?' selected':''}>${h(v)}</option>`).join('');
  const field=(name,label,control)=>`<label class="s-field"><span>${h(label)}</span>${control}</label>`;
  const input=(name,label,value='',extra='')=>field(name,label,`<input name="${h(name)}" value="${h(value)}" ${extra}>`);
  const select=(name,label,pairs,value)=>field(name,label,`<select name="${h(name)}">${options(pairs,value)}</select>`);
  const area=(name,label,value='',extra='')=>field(name,label,`<textarea rows="4" name="${h(name)}" ${extra}>${h(value)}</textarea>`);
  const choice=(name,value,label,subtitle='',checked=false)=>`<label class="field-option"><input type="checkbox" name="${h(name)}" value="${h(value)}"${checked?' checked':''}><span>${h(label)}${subtitle?'<small>'+h(subtitle)+'</small>':''}</span></label>`;
  const submitBar=(label,glyph='check')=>`<p class="form-error" role="alert"></p><div class="sd-actions"><button class="ml-btn ml-primary" type="submit">${icon(glyph)}${h(label)}</button></div>`;
  const form=(key,body,label,id='')=>`<form data-form="${h(key)}" data-key="${h(id)}">${body}${submitBar(label)}</form>`;
  const toolsFor=(kind,x)=>`<div class="icon-tools">${buttonIcon(kind,'编辑 '+x.name,'pencil',x.id)}${buttonIcon('remove-'+kind,'删除 '+x.name,'trash-2',x.id)}</div>`;
  function statusKey(kind,x) {
    try { return BrowserKeys.read(kind,x)?'已存于本浏览器':x.requiresKey?'本浏览器待填写':'未设置密钥'; }
    catch { return '浏览器存储不可用'; }
  }

  function navigation(active) {
    document.querySelector('#navigation').innerHTML=nav.map(([label,links])=>`<div class="rail-label">${h(label)}</div>`+links.map(([key,name,glyph])=>
      `<a class="nav-link" href="#${key}" ${(active===key || (active==='report' && key==='jobs'))?'aria-current="page"':''}>${icon(glyph)}${h(name)}</a>`).join('')).join('');
  }
  function jobs() {
    const {runs,profiles,catalog}=workspace, fp=currentVersion();
    const active=runs.filter(r=>['queued','running'].includes(r.state));
    const history=runs.length?table(['任务','待测连接','状态','发起时间'],runs.map(r=>[
      `<a class="factlink mono" href="#report/${h(r.id)}">${h(r.id)}</a>`,h(r.target),badge(r.state),h(time(r.created))])):
      empty('尚无检测任务。'+(profiles.length?'选择连接和检测项即可发起首个任务。':'添加模型连接后即可发起首个任务。'),'list-checks');
    const connections='<section class="section">'+sub('模型连接',internal('profiles','管理连接','settings-2'))+
      (profiles.length?profiles.slice(0,5).map(x=>'<div class="source-row"><div><b>'+h(x.name)+'</b><small>'+h(x.model)+'</small></div><span class="tag">'+h(modes[x.protocol])+'</span></div>').join(''):action('profile','添加模型连接','plug-zap'))+'</section>';
    return title('任务与报告',action('refresh','刷新','refresh-cw')+internal('new','发起检测','plus',true))+
      '<div class="strip">'+stat('检测任务',fmt(runs.length),active.length+' 个正在排队或运行','activity')+
      stat('模型连接',fmt(profiles.length),'已配置的待测或对照端点','cable')+
      stat('基准题目',fmt(catalog.reduce((n,b)=>n+b.count,0)),catalog.length+' 套公开来源基准','library-big')+
      stat('参考指纹',fp?fmt(fp.models.length):'准备中',workspace.fingerprint.auto?'自动更新已开启':'手动更新','fingerprint')+'</div>'+
      `<div class="work-grid"><div><section class="section">${sub('检测记录')}${history}</section>${connections}</div><section class="section">${sub('检测能力')}${Object.entries(stages).map(([k,[label,glyph]])=>
        `<div class="source-row"><div><b>${icon(glyph)}${label}</b><small>${({reasoning:'数学、推理、代码与自建题库',cache:'原样复读、改头复读、改尾复读',rewrite:'受控输出与对照差异',fingerprint:'Dubias 库内候选与有效样本',performance:'请求成功率、首文本耗时、P50 与 P95'})[k]}</small></div><a href="#new/${k}">配置</a></div>`).join('')}</section></div>`;
  }
  function newRun(pick='') {
    const {profiles,sources,catalog}=workspace;
    if(!profiles.length)return title('发起检测')+empty('需要一个待测模型连接。','cable')+action('profile','添加模型连接','plus','',true);
    const ends=profiles.map(p=>[p.id,p.name+' · '+p.model]);
    const bankList=[...catalog.map(b=>[b.key,b.title,b.category+' · '+b.count+' 题']),...BenchLibrary.all().filter(b=>b.items.length).map(b=>[b.key,b.title,'工作区题库 · '+b.items.length+' 题'])];
    const one=Object.hasOwn(stages,pick), chosen=bankList.find(([key])=>key===pick)?.[0] || 'gsm8k';
    const personal=BenchLibrary.get(chosen);
    const local=Object.entries(stages).map(([key,[label]])=>choice('stages',key,label,'',one?key===pick:key==='reasoning')).join('');
    const listSources=rows=>rows.map(s=>choice('stages',s.id,s.name,kinds[s.kind])).join('');
    const ext=listSources(sources.filter(s=>s.kind!=='modeltrace'));
    const traces=listSources(sources.filter(s=>s.kind==='modeltrace'));
    const consents=sources.filter(s=>!['rule','modeltrace'].includes(s.kind)).map(s=>`<div data-consent="${h(s.id)}" hidden class="callout notice-warn">${choice('consent',s.id,'授权本次提交给 '+s.name,s.url+' · 发送'+(s.forwardKey?'端点、模型 ID 和目标 API Key':'端点和模型 ID'))}</div>`).join('');
    return title('发起检测')+`<form data-form="run" class="run-form"><fieldset class="form-section"><legend>模型连接</legend><div class="form-grid">${select('profile','待测连接',ends,ends[0][0])}${select('baseline','对照连接',[['','无对照'],...ends],'')}</div></fieldset>
      <fieldset class="form-section"><legend>本地检测</legend><div class="options-grid">${local}${traces}</div></fieldset>
      <fieldset class="form-section" data-when="reasoning"><legend>推理题库</legend><div class="options-grid">${bankList.map(([key,name,desc])=>choice('banks',key,name,desc,key===chosen)).join('')}</div>
      ${select('answerMode','作答方式',[['single','逐题作答'],['sheet','工作区题库整卷作答（按题号判分）']],chosen==='reasoning-18'?'sheet':'single')}</fieldset>
      <fieldset class="form-section"><legend>第三方与自定义检测</legend><div class="options-grid">${ext}</div>${consents}</fieldset>
      <fieldset class="form-section"><legend>采样参数</legend><div class="form-grid four">
      ${input('limit','抽题数（跨所选题库合计）',personal?.items.length || 5,'type="number" min="1" max="50000" required')}${input('seed','抽题种子',42,'type="number" required')}
      ${input('rounds','缓存、改写及性能轮次',3,'type="number" min="1" max="100" required')}${input('blocks','缓存前缀块数',1536,'type="number" min="1" max="32768" required')}
      ${input('maxTokens','单题输出 token 上限',1024,'type="number" min="1" max="131072" required')}</div>
      </fieldset>
      <p class="callout">ModelTrace 的模型密钥只发往待测端点，本机保存比对结果。其他检测按所选任务将所需密钥交给本机进程，任务结束后释放。</p>
      ${submitBar('提交检测','play')}</form>`;
  }
  function displayRunFields() {
    const f=view.querySelector('form[data-form=run]'); if(!f)return;
    const chosen=new Set(new FormData(f).getAll('stages'));
    for(const row of f.querySelectorAll('[data-consent]')){
      row.hidden=!chosen.has(row.dataset.consent);row.querySelector('input').required=!row.hidden;
    }
    f.querySelector('[data-when]').hidden=!chosen.has('reasoning');
  }
  function connections() {
    return title('模型连接',action('profile','添加连接','plus','',true))+
      (workspace.profiles.length?table(['名称 / 模型','协议','服务地址','凭据','操作'],workspace.profiles.map(p=>[
        '<b>'+h(p.name)+'</b><br><code>'+h(p.model)+'</code>',h(modes[p.protocol]),h(p.url),h(statusKey('profile',p)),toolsFor('profile',p)])):
      empty('尚未配置模型连接。','cable'));
  }
  function credentials(kind,x) {
    const hasKey=!!BrowserKeys.read(kind,x);
    const label=kind==='profile'?'API 密钥（当前浏览器）':'平台 API 密钥（当前浏览器）';
    const placeholder=hasKey?'已保存，留空保留原密钥':x.requiresKey?'在此浏览器输入一次':'免密服务可留空';
    return field('',label,'<input type="password" data-browser-key autocomplete="new-password" spellcheck="false" maxlength="16384" placeholder="'+h(placeholder)+'">')+
      '<p class="callout">密钥保存在此浏览器。ModelTrace 直连模型，其他检测按需将密钥交给本机进程。</p>'+
      (hasKey || x.requiresKey?'<label class="field-option"><input type="checkbox" data-clear-key><span>清除密钥</span></label>':'');
  }
  function profileForm(id) {
    const x=workspace.profiles.find(p=>p.id===id)||{};
    show(id?'编辑模型连接':'添加模型连接',form('profile',
      input('name','连接名称',x.name,'required placeholder="例如 官方对照"')+'<div class="form-grid">'+
      select('protocol','协议',Object.entries(modes),x.protocol||'chat')+input('model','模型 ID',x.model,'required')+'</div>'+
      input('url','API 服务地址',x.url,'type="url" required placeholder="https://api.example.com/v1"')+credentials('profile',x)+
      input('timeout','单次请求超时（秒）',x.timeout||90,'type="number" min="1" max="1200" required')+
      choice('modernLimits','1','Chat 使用 max_completion_tokens','适用于要求该字段的模型',x.modernLimits)+
      choice('trustedReference','1','可信的指纹对照端点','作为对照时，吻合的样本可用于检验新版指纹库',x.trustedReference),'保存连接',id));
  }
  function sourcesPage() {
    return title('检测来源',action('rule','新建规则','list-checks')+action('webhook','接入服务','plus','',true))+
      workspace.sources.map(s=>s.kind==='modeltrace'?`<div class="source-row"><div><b>${h(s.name)}</b><small>${h(kinds[s.kind])}</small></div><span class="tag">浏览器执行</span></div>`:
        `<div class="source-row"><div><b>${icon(s.kind==='rule'?'list-checks':'network')}${h(s.name)}</b><small>${h(kinds[s.kind])} · ${h(s.kind==='rule'?s.mode:s.url)}${s.kind==='rule'?'':' · '+h(statusKey('source',s))}</small></div><div class="button-row"><span class="tag">${s.kind==='rule'?'本地执行':s.forwardKey?'提交目标凭据':'仅提交模型信息'}</span>${toolsFor('source',s)}</div></div>`).join('')+
      '<section class="section">'+sub('报告导入')+'<p class="micro">Oken、TestLLM、禾维、ModelTrace 等来源可在任务报告中附加原报告链接或 JSON。</p></section>';
  }
  function sourceForm(id,kind) {
    const x=workspace.sources.find(s=>s.id===id) || {kind};
    const type=x.kind;
    const typeField=id?'<p class="callout">'+h(kinds[type])+'</p>':select('kind','适配器',Object.entries(kinds).filter(([k])=>type==='rule'?k==='rule':!['rule','modeltrace'].includes(k)),type);
    let body=typeField+input('name','来源名称',x.name,'required');
    if(type==='rule')body+=area('prompt','测试提示词',x.prompt,'required')+
      select('mode','比较方式',[['equals','全文等于'],['contains','文本包含'],['json','JSON 字段等于']],x.mode||'equals')+
      input('field','JSON 字段路径',x.field,'placeholder="例如 data.label"')+area('expected','预期值',x.expected,'required');
    else body+=input('url','服务地址',x.url,'type="url" required')+credentials('source',x)+
      '<div data-key-option>'+choice('forwardKey','1','服务需要目标模型密钥','每次任务单独授权',x.forwardKey)+'</div>'+
      '<div data-polling-options>'+input('pollUrl','结果地址模板',x.pollUrl,'placeholder="https://example.com/jobs/{id}"')+'<div class="form-grid">'+
      input('idField','提交回包的任务 ID 字段',x.idField||'id')+input('statusField','轮询回包的状态字段',x.statusField||'status')+
      input('verdictField','判词字段',x.verdictField||'verdict')+input('doneStates','完成状态（逗号分隔）',x.doneStates||'done,completed,success')+
      input('failedStates','失败状态（逗号分隔）',x.failedStates||'error,failed,cancelled')+'</div></div>';
    show(id?'编辑来源':type==='rule'?'新建本地规则':'接入检测服务',form('source',body,'保存来源',id));
    sourceFields(type);
  }
  function sourceFields(kind) {
    const poll=document.querySelector('[data-polling-options]'),key=document.querySelector('[data-key-option]');
    if(poll)poll.hidden=kind!=='polling';
    if(key)key.hidden=!['webhook','polling'].includes(kind);
  }
  function packsPage() {
    return title('基准题库',internal('library','我的题库','notebook-pen'))+'<div class="catalog-list">'+workspace.catalog.map(b=>
      `<div class="source-row"><div><b>${icon('book-open')}${h(b.title)}</b><small>${h(b.author)} · ${h(b.category)} · ${h(b.split)} · ${h(b.license)}</small></div><div class="button-row"><span class="tag">${fmt(b.count)} 题</span>${b.published?'<span class="tag good">已公开</span>':''}${internal('packs/'+b.key,'浏览题目','list')}${action('publish-pack','公开设置','globe',b.key)}${internal('new/'+b.key,'以此检测','play')}</div></div>`).join('')+'</div>';
  }
  function packView(b) {
    return title(b.title,internal('packs','全部基准','arrow-left')+outside(b.url,'原始题库')+internal('new/'+b.key,'以此检测','play',true))+
      facts([['发布者',b.author],['评测分割',b.split],['许可',b.license],['总题数',b.count],['版本 SHA-256',b.revision]])+
      `<form data-form="pack-search" class="collection-search">${input('query','搜索题号或题干',packQuery,'type="search"')}<button class="ml-btn" type="submit">${icon('search')}搜索</button></form>`+
      b.items.map(q=>detail(q.id+' · '+q.text.split('\n')[0].slice(0,100),formatPrompt(q.text)+raw(q.answer,'参考答案')+raw(q.tests,'测试组'))).join('')+
      `<div class="source-row"><span>${b.total?packOffset+1:0} 至 ${Math.min(packOffset+30,b.total)} / ${b.total}</span><div class="button-row">${packOffset?action('prev','上一页','chevron-left'):''}${packOffset+30<b.total?action('next','下一页','chevron-right'):''}</div></div>`;
  }
  function fingerprintPage() {
    const f=workspace.fingerprint, v=currentVersion();
    return title('指纹参考库',action('fp-check','检查上游','refresh-cw')+(f.previous?action('fp-rollback','回退版本','undo-2'):''))+
      facts([['ModelTrace 提交',workspace.resources?.traceCommit],['检测资源更新',workspace.resources?.message || '等待首次自动检查'],['资源检查时间',time(workspace.resources?.checked)]])+
      facts([['当前 Dubias SDK',workspace.resources?.sdk],['收录身份',v?.models.length],['数据检查时间',time(f.checked)],['指纹数据来源','npm · lmfpd-data'],['数据发布号',f.release||'等待查询'],['更新周期','服务运行期间每 6 小时']])+
      `<label class="field-option"><input type="checkbox" id="fp-auto"${f.auto?' checked':''}><span>自动更新 Dubias 指纹数据</span></label>${f.message?'<p class="callout">'+h(f.message)+'</p>':''}`+
      '<section class="section">'+sub('本地版本')+workspace.versions.map(x=>detail(x.builtAt+' · '+x.models.length+' 个身份'+(x.id===f.current?' · 当前使用':''),
        facts([['快照 SHA-256',x.id],['模型数据 SHA-256',x.detectorHash||x.id],['安装时 SDK',x.sdk],['验证用例',x.controls]])+raw(x.models,'收录型号'))).join('')+'</section>';
  }
  function exportReport() {
    const snapshot=view.cloneNode(true);
    snapshot.querySelectorAll('button,form,a[download],a[href^="#"]').forEach(node=>node.remove());
    snapshot.removeAttribute('tabindex');
    const styles=Array.from(document.styleSheets).filter(sheet=>
      sheet.href && ['/base.css','/studio.css','/app.css'].some(path=>sheet.href===location.origin+path));
    const css=styles.flatMap(sheet=>Array.from(sheet.cssRules,rule=>rule.cssText)).join('\n');
    const doc='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
      '<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'+
      '<title>'+h(run.id+' · ModelLens 检测报告')+'</title><style>'+css+'</style></head>'+
      '<body><div id="ml-console-demo" class="offline-report">'+snapshot.outerHTML+'</div></body></html>';
    LensUI.download(run.id+'-report.html',doc,'text/html;charset=utf-8');
  }
  // Route changes supersede outstanding fetches. Polling preserves open evidence and text selection.
  async function draw(reload=false) {
    clearTimeout(timer);
    const epoch=++generation;
    let [key,id]=route();key=key||'jobs';
    const last=view.dataset.route, same=last===location.hash;
    if(key!=='packs' || !same){packOffset=0;packQuery='';}
    try {
      if(!workspace||reload)await refresh();
      let html;
      if(key==='report' && id){const r=await api('/api/runs/'+encodeURIComponent(id));if(epoch!==generation)return;run=r;html=renderReport(r);}
      else if(key==='packs' && id)html=packView(await api('/api/packs/'+encodeURIComponent(id)+'?offset='+packOffset+'&q='+encodeURIComponent(packQuery)));
      else if(key==='library')html=BenchLibrary.render();
      else if(key==='new')html=newRun(id);
      else if(key==='profiles')html=connections();
      else if(key==='sources')html=sourcesPage();
      else if(key==='fingerprints')html=fingerprintPage();
      else if(key==='packs')html=packsPage();
      else html=jobs();
      if(epoch!==generation)return;
      const states=new Map();
      if(same && key==='report')for(const d of view.querySelectorAll('details'))states.set(d.dataset.evidence || d.querySelector('summary').textContent,d.open);
      navigation(key); view.innerHTML=html;view.dataset.route=location.hash;
      for(const d of view.querySelectorAll('details')){const text=d.dataset.evidence || d.querySelector('summary').textContent;if(states.has(text))d.open=states.get(text);}
      displayRunFields();icons();
      if(!same)window.scrollTo(0,0);
      if((key==='report' && ['queued','running'].includes(run.state)) || (key==='jobs' && workspace.runs.some(r=>['queued','running'].includes(r.state))))timer=setTimeout(()=>draw(true),1800);
      else if(key==='fingerprints')timer=setTimeout(()=>{if(!document.querySelector('dialog').open)draw(true);},12000);
    }catch(e){if(epoch===generation){view.innerHTML=title('无法读取工作区')+'<p class="callout notice-warn">'+h(e.message)+'</p>'+action('refresh','重试','refresh-cw');icons();}}
  }
  async function act(act,key) {
    if(act==='export-report' && run?.id===key)return exportReport();
    if(act==='refresh')return draw(true);
    if(act==='profile')return profileForm(key);
    if(['source','rule','webhook'].includes(act))return sourceForm(key,act);
    if(act.startsWith('remove-')){
      const kind=act.slice(7), x=workspace[kind==='source'?'sources':'profiles'].find(p=>p.id===key);
      return show('删除'+(kind==='source'?'来源':'连接'),form(act,'<p>'+h(x.name)+' 将从工作区移除。已有任务保留配置快照。</p>','确认删除',key));
    }
    if(act==='publish-pack'){
      const b=workspace.catalog.find(v=>v.key===key);
      return show(b.title+' · 公开设置',form('publish-pack',choice('visible','1','在公开目录展示此题库','',b.published)+
        choice('answers','1','公开参考答案','',b.answersVisible)+(b.published?'<a class="ml-btn" href="/p/pack-'+h(key)+'" target="_blank" rel="noopener">打开公开页</a>':''),'保存公开设置',key));
    }
    if(act==='attach')return show('附加第三方结果',form('attach',input('name','来源名称','','required list="source-names"')+
      '<datalist id="source-names">'+['Oken','TestLLM','禾维','ModelTrace','CCTest','BazaarLink'].map(x=>'<option>'+x+'</option>').join('')+'</datalist>'+
      input('url','第三方原报告链接','','type="url"')+area('verdict','来源判词')+
      field('upload','读取 JSON 文件','<input type="file" accept=".json,application/json" data-json-file>')+area('raw','原始 JSON'),'附加到任务',key));
    if(act==='rescore')return show('复核指纹',form('rescore',select('version','使用本地快照',workspace.versions.map(v=>[v.id,v.builtAt+' · '+v.id.slice(0,12)]),workspace.fingerprint.current),'使用已存样本复核',key));
    if(act==='cancel')return show('取消检测',form('cancel','<p>将停止后续请求，保留已完成的证据。已提交的第三方任务可能继续计费。</p>','取消任务',key));
    if(act==='resume'){
      const pending=Object.keys(run.results).filter(s=>['running','pending'].includes(run.results[s].state));
      const sources=run.spec.sources.filter(s=>Object.hasOwn(kinds,s.kind));
      await api('/api/runs/'+key+'/resume',{credentials:BrowserKeys.forRun({...run.spec,sources},pending,stages)});
      return draw(true);
    }
    if(act==='fp-check'){await api('/api/fingerprint',{action:'check'});notice('已开始检查上游。');return draw(true);}
    if(act==='fp-rollback')return show('回退参考库',form('rollback','<p>新任务将使用前一版参考库。</p>','确认回退'));
    if(act==='prev' || act==='next'){packOffset=Math.max(0,packOffset+(act==='prev'?-30:30));return draw();}
  }
  async function saveConnection(f,metadata) {
    const kind=f.dataset.form, collection=kind==='profile'?'profiles':'sources';
    const old=workspace[collection].find(x=>x.id===f.dataset.key);
    const key=f.querySelector('[data-browser-key]')?.value.trim() || '';
    const clear=!!f.querySelector('[data-clear-key]')?.checked;
    if(key && clear)throw Error('请在更换密钥和清除密钥中选择一项。');
    const existing=old && old.kind!=='rule' && BrowserKeys.read(kind,old);
    metadata.requiresKey=!clear && !!(key || existing || old?.requiresKey);
    const saved=await api('/api/'+collection,{...metadata,id:f.dataset.key});
    f.dataset.key=saved.id;
    if(key || clear || (existing && !BrowserKeys.read(kind,saved)))BrowserKeys.write(kind,saved,key);
  }
  async function submit(f) {
    const fd=new FormData(f), a=Object.fromEntries(fd), key=f.dataset.key, type=f.dataset.form;
    if(type==='run'){
      const p={...a,stages:fd.getAll('stages'),banks:fd.getAll('banks'),consent:fd.getAll('consent')};
      if(p.stages.includes('reasoning') && !p.banks.length)throw Error('请选择至少一个题库。');
      const spec={profile:workspace.profiles.find(x=>x.id===p.profile),baseline:workspace.profiles.find(x=>x.id===p.baseline),sources:workspace.sources};
      const credentials=BrowserKeys.forRun(spec,p.stages,stages);
      const browserResults={};
      const traces=spec.sources.filter(s=>s.kind==='modeltrace' && p.stages.includes(s.id));
      if (traces.length) {
        const profile=spec.profile, key=BrowserKeys.read('profile',profile);
        if (profile.requiresKey && !key) throw Error('请先在当前浏览器填写模型密钥。');
        const {workbenchTrace}=await import('/trace-client/modeltrace.js');
        const controller=new AbortController();
        const cancel=document.createElement('button');
        cancel.type='button';cancel.className='ml-btn';cancel.textContent='停止采样';
        cancel.onclick=()=>controller.abort();
        f.querySelector('.sd-actions').append(cancel);
        const stop=()=>controller.abort();
        window.addEventListener('hashchange',stop,{once:true});
        try {
          for (const source of traces) {
            let count=0;
            const result=await workbenchTrace(profile,key,controller.signal,()=>{
              f.querySelector('.form-error').textContent='ModelTrace 正在浏览器采样，第 '+(++count)+' 次请求。';
            });
            browserResults[source.id]={profile:[profile.id,profile.protocol,profile.url,profile.model,profile.modernLimits],result};
          }
        } catch(e) {if (controller.signal.aborted) throw Error('浏览器采样已停止。'); throw e;}
        finally {window.removeEventListener('hashchange',stop);cancel.remove();}
      }
      const task=await api('/api/runs',{...p,browserResults,credentials});
      location.hash='report/'+task.id;return;
    }
    if(type==='pack-search'){packQuery=a.query;packOffset=0;return draw();}
    if(type==='rescore'){const task=await api('/api/runs/'+key+'/rescore',{version:a.version});close();location.hash='report/'+task.id;return;}
    if(type==='profile')await saveConnection(f,{...a,modernLimits:fd.has('modernLimits'),trustedReference:fd.has('trustedReference')});
    if(type==='source')await saveConnection(f,{...a,forwardKey:fd.has('forwardKey')});
    if(type==='remove-profile'||type==='remove-source'){
      await api('/api/'+(type==='remove-profile'?'profiles':'sources')+'/'+encodeURIComponent(key)+'/delete',{});
      BrowserKeys.write(type.slice(7),{id:key},'');
    }
    if(type==='publish-pack')await api('/api/packs/'+encodeURIComponent(key)+'/publish',{visible:fd.has('visible'),answers:fd.has('answers')});
    if(type==='attach') {
      let parsed=null;
      if(a.raw.trim())try{parsed=JSON.parse(a.raw);}catch{throw Error('原始结果需要有效的 JSON。');}
      await api('/api/runs/'+key+'/attach',BrowserKeys.redactAttachment({name:a.name,url:a.url,verdict:a.verdict,raw:parsed}));
    }
    if(type==='cancel')await api('/api/runs/'+key+'/cancel',{});
    if(type==='rollback')await api('/api/fingerprint',{action:'rollback'});
    close();await draw(true);notice('已更新。');
  }
  root.addEventListener('click',async e=>{
    const b=e.target.closest('[data-act]');if(!b)return;
    try{await act(b.dataset.act,b.dataset.key);}catch(err){notice(err.message);}
  });
  document.querySelector('dialog').addEventListener('close',e=>{
    const key=e.target.querySelector('[data-browser-key]');if(key && !e.target.open)key.value='';
  });
  root.addEventListener('change',async e=>{
    try{
      if(e.target.name==='stages')displayRunFields();
      if(e.target.name==='kind' && e.target.form?.dataset.form==='source')sourceFields(e.target.value);
      if(e.target.id==='fp-auto'){await api('/api/fingerprint',{action:e.target.checked?'enable':'disable'});await draw(true);}
      if(e.target.hasAttribute('data-json-file') && e.target.files[0])e.target.form.elements.raw.value=await e.target.files[0].text();
    }catch(err){notice(err.message);}
  });
  root.addEventListener('submit',async e=>{
    const f=e.target;if(!f.dataset.form)return;e.preventDefault();
    const button=f.querySelector('[type=submit]');button.disabled=true;
    try{await submit(f);}catch(err){const out=f.querySelector('.form-error');if(out)out.textContent=err.message;else notice(err.message);}
    finally{button.disabled=false;}
  });
  BenchLibrary.bind(root,()=>draw(),key=>{location.hash='new/'+key;});
  window.addEventListener('hashchange',()=>draw(true));
  (async()=>{try{await BenchLibrary.load();await draw(true);}catch(err){view.textContent=err.message;}})();
})();
