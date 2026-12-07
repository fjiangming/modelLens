'use strict';

window.ReportDesk = (() => {
  const {h,icon,btn,link,show,download,formatPrompt}=LensUI;
  let view='overview', filter='all';
  const views={overview:'检测概览',questions:'逐题明细',sources:'来源归档'};
  const states={correct:'正确',wrong:'错误',missing:'未作答'};
  const at=(r)=>r.createdAt || ('2026-'+r.time.replace(' ','T')+':00+08:00');
  const time=value=>new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
  function normalized(value,kind) {
    const text=value.trim();
    if(kind==='选择')return text.toUpperCase();
    if(kind==='有序答案')return text.replace(/^<|>$/g,'').split(/[,，]/).map(x=>x.trim().toLowerCase()).join(',');
    if(kind==='数值' && /^[+-]?\d+(?:[./]\d+)?$/.test(text)){
      const [n,d='1']=text.split('/');
      if(Number(d)!==0)return String(Number(n)/Number(d));
    }
    return text;
  }
  function alternative(q) {
    if(q.kind==='选择')return q.answer.toUpperCase()==='A'?'B':'A';
    if(q.kind==='数值'){
      const candidate=String(Math.trunc(Number(normalized(q.answer,q.kind)))+1);
      return normalized(q.answer,q.kind)===candidate?'0':candidate;
    }
    if(q.kind==='有序答案')return q.answer.split(/[,，]/).reverse().join(',')+' ?';
    return q.answer==='unknown'?'n/a':'unknown';
  }
  function measure(r,bank) {
    const rows=bank.items.map((q,i)=>{
      const official=(i%18===10)?alternative(q):q.answer;
      let actual=official;
      if(r.target!=='direct' && (i%18===3 || i%18===13))actual=alternative(q);
      if((r.target==='relay'&&i%18===17)||(r.target==='sparse'&&i%4===2))actual=null;
      const equal=v=>normalized(v,q.kind)===normalized(q.answer,q.kind);
      return {...q,actual,official,officialCorrect:equal(official),status:actual===null?'missing':equal(actual)?'correct':'wrong',
        ms:actual===null?null:410+(i*97+(r.target==='direct'?21:184))%1300};
    });
    return {key:bank.key||'reasoning-18',title:bank.title,revision:bank.revision||1,instructions:bank.instructions,rows};
  }
  function stats(a) {
    const rows=a?.rows||[], n=rows.length, correct=rows.filter(q=>q.status==='correct').length;
    const missing=rows.filter(q=>q.status==='missing').length,official=rows.filter(q=>q.officialCorrect).length;
    return {n,correct,missing,wrong:n-missing-correct,official,rate:n?+(100*correct/n).toFixed(1):0};
  }
  function safeUrl(value) {
    if(!value)return '';
    try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}
  }
  function redact(raw) {
    if(Array.isArray(raw))return raw.map(redact);
    if(raw && typeof raw==='object'){
      return Object.fromEntries(Object.entries(raw).map(([k,v])=>[k, /^(authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie|set-cookie|password|secret)$/i.test(k)?'[已隐藏]':redact(v)]));
    }
    return raw;
  }
  function makeArtifact(s,r,modelName) {
    const collectedAt=at(r);
    if(s.type==='import'){
      return {provider:s.name,origin:'手动导入',recordId:s.raw?.taskId||s.raw?.runId||s.raw?.id||('IMPORT-'+r.number),
        status:'已归档',verdict:s.verdict,ms:null,collectedAt,items:[],raw:s.raw??null,url:safeUrl(s.url)};
    }
    const cc=s.id==='cc', sparse=r.target==='sparse', failed=cc&&sparse;
    const recordId=(cc?'CC-':'BZ-')+String(r.number).padStart(5,'0');
    const verdict=failed?'来源超时':cc?'协议结构吻合':sparse?'有效样本较少':'家族特征吻合';
    const items=failed?[]:cc?[['消息结构','符合样本'],['流事件顺序','符合样本'],['身份版本','来源未判定']]:
        [['家族特征',sparse?'样本偏少':'家族一致'],['具体型号','证据不足'],['响应格式',r.target==='relay'?'有附加文案':'无额外文案']];
    const raw=failed?null:cc?{taskId:recordId,model:modelName,state:'completed',result:{verdict,observations:Object.fromEntries(items)}}:
      {runId:recordId,status:'completed',findings:items.map(([name,value])=>({name,value})),verdict};
    return {provider:s.name,origin:'模拟三方回包',recordId,status:failed?'超时':'已归档',verdict,ms:failed?5000:cc?1640:2180,
      collectedAt,items,raw,url:'',transport:failed?{status:'poll_timeout',taskId:recordId,waitedMs:5000}:null};
  }
  function freeze(r,bank,defs,modelName) {
    if(r.caps.includes('iq'))r.assessment=measure(r,bank);
    r.artifacts={};
    for(const s of defs.filter(s=>r.sources.includes(s.id))){
      if(['bazaar','cc'].includes(s.id)||s.type==='import')r.artifacts[s.id]=makeArtifact(s,r,modelName);
    }
    return r;
  }
  const artifactBtn=id=>'<button type="button" class="ml-textbtn result-link" data-raw="'+h(id)+'">'+icon('file-search')+'查看三方结果</button>';
  function openArtifact(r,id) {
    const a=r.artifacts?.[id]; if(!a)return;
    const info=[['来源',a.provider],['任务 ID',a.recordId],['归档时间',time(a.collectedAt)],['耗时',a.ms===null?'来源未提供':a.ms+' ms']];
    const metrics=a.items.length?'<table class="ml-table"><thead><tr><th>来源检测项</th><th>原始判词</th></tr></thead><tbody>'+a.items.map(([k,v])=>'<tr><td>'+h(k)+'</td><td>'+h(v)+'</td></tr>').join('')+'</tbody></table>':'';
    const raw=a.raw??a.transport;
    const external=a.url?link(a.url,'打开三方原报告','external-link'):'';
    show(a.provider+' · 检测结果','<div class="archive-lead"><span class="flag">'+h(a.origin)+'</span><h3>'+h(a.verdict)+'</h3></div><dl class="facts">'+
      info.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+h(v)+'</dd></div>').join('')+'</dl>'+metrics+
      (a.status==='超时'?'<p class="inline-note warn">本次轮询超时，尚未取得第三方报告。</p>':'')+
      (raw!==null&&raw!==undefined?'<details class="raw-block" open><summary>'+h(a.raw!==null?'归档 JSON':'轮询记录')+'</summary><pre>'+h(JSON.stringify(raw,null,2))+'</pre></details>':'<p class="muted">此来源仅附有判词或原报告链接。</p>')+
      '<div class="sd-actions">'+external+(raw!==null&&raw!==undefined?'<button type="button" class="ml-btn" data-download-raw="'+h(id)+'">'+icon('download')+'下载 JSON</button>':'')+'</div>');
  }
  function tabs(r) {
    return '<div class="report-tabs" aria-label="报告视图">'+Object.entries(views).map(([k,v])=>'<button type="button" data-report-view="'+k+'" aria-pressed="'+(view===k)+'">'+icon({overview:'layout-dashboard',questions:'list-checks',sources:'archive'}[k])+v+
      (k==='questions'?' <small>'+stats(r.assessment).n+'</small>':k==='sources'?' <small>'+r.sources.length+'</small>':'')+'</button>').join('')+'</div>';
  }
  function summary(r) {
    const a=r.assessment,s=stats(a);
    const archives=Object.values(r.artifacts||{}),remote=archives.filter(x=>x.origin!=='手动导入');
    const imported=archives.length-remote.length;
    const meta=[['推理题库',a?a.title+' · v'+a.revision:'本次未选'],['作答覆盖',a?(s.n-s.missing)+' / '+s.n+' 题':'本次未选'],
      ['三方返回',remote.filter(x=>x.status!=='超时').length+' / '+remote.length+' 份'+(imported?' · 另导入 '+imported+' 份':'')],
      ['采集时间',time(at(r))]];
    return '<dl class="report-facts">'+meta.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+h(v)+'</dd></div>').join('')+'</dl>';
  }
  function reviewQueue(r) {
    const s=stats(r.assessment),lines=[];
    if(s.wrong+s.missing)lines.push('<button type="button" data-review-questions>'+icon('list-filter')+'逐题复核 · '+s.wrong+' 错 / '+s.missing+' 未答'+icon('arrow-up-right')+'</button>');
    for(const [id,a] of Object.entries(r.artifacts||{})){
      if(a.status==='超时')lines.push('<button type="button" data-raw="'+h(id)+'">'+icon('timer')+h(a.provider)+' · 轮询超时'+icon('arrow-up-right')+'</button>');
    }
    const differences=(r.measurements.rewrite||[]).filter(x=>x.official!==x.observed).length;
    if(differences)lines.push('<button type="button" data-cap="rewrite">'+icon('scan-text')+'渠道输出 · '+differences+' 轮有附加文案'+icon('arrow-up-right')+'</button>');
    return lines.length?'<div class="review-queue"><h3>待复核记录</h3>'+lines.join('')+'</div>':'';
  }
  function reasoning(r) {
    const a=r.assessment,s=stats(a); if(!a)return '';
    const kinds=[...new Set(a.rows.map(q=>q.kind))];
    return '<div class="ml-panel-head"><h2>推理能力对照</h2><span class="ml-note">'+h(a.title)+' · v'+a.revision+'</span></div>'+
      '<table class="ml-table"><thead><tr><th>题型</th><th>待测正确</th><th>官方对照正确</th></tr></thead><tbody>'+
      kinds.map(k=>{const t=stats({rows:a.rows.filter(q=>q.kind===k)});return '<tr><td>'+h(k)+'</td><td>'+t.correct+' / '+t.n+'</td><td>'+t.official+' / '+t.n+'</td></tr>';}).join('')+'</tbody></table>'+
      '<div class="inline-note">'+icon('list-checks')+'题库正确率 '+s.rate+'% · '+s.wrong+' 题错误 · '+s.missing+' 题未作答</div><button type="button" class="ml-textbtn" data-report-view="questions">'+icon('arrow-up-right')+'查看逐题明细</button>';
  }
  function questionList(r) {
    const a=r.assessment;
    if(!a)return '<div class="workspace-empty">本次检测没有选择推理题库。</div>';
    const s=stats(a);
    const filtered=a.rows.filter(q=>filter==='all'||(filter==='issues'?q.status!=='correct':q.status===filter));
    const choices={all:'全部 '+s.n,issues:'错漏 '+(s.wrong+s.missing),correct:'正确 '+s.correct,missing:'未答 '+s.missing};
    return '<div class="section-top"><div><div class="kicker">作答记录 · v'+a.revision+'</div><h2>'+h(a.title)+'</h2></div><div class="ml-seg">'+Object.entries(choices).map(([k,v])=>'<button type="button" data-qfilter="'+k+'" aria-pressed="'+(filter===k)+'">'+v+'</button>').join('')+'</div></div>'+
      '<div class="scoreline" aria-label="得分分布"><span class="correct" style="flex:'+s.correct+'"></span><span class="wrong" style="flex:'+s.wrong+'"></span><span class="missing" style="flex:'+s.missing+'"></span></div><div class="q-legend"><i class="correct"></i>正确 '+s.correct+'<i class="wrong"></i>错误 '+s.wrong+'<i class="missing"></i>未作答 '+s.missing+'</div>'+
      '<div class="answers-grid">'+filtered.map(q=>'<details class="report-question"><summary><code>'+h(q.id)+'</code><span class="q-preview">'+h(q.text.split('\n')[0])+'</span><small>'+h(q.kind)+'</small><b class="answer-status '+q.status+'">'+states[q.status]+'</b>'+icon('chevron-down')+'</summary><div class="question-body">'+formatPrompt(q.text)+'<dl class="facts"><div><dt>参考答案</dt><dd>'+h(q.answer)+'</dd></div><div><dt>模型作答</dt><dd>'+h(q.actual??'未返回')+'</dd></div><div><dt>官方对照作答</dt><dd>'+h(q.official)+'</dd></div><div><dt>渠道耗时</dt><dd>'+h(q.ms===null?'超时':q.ms+' ms')+'</dd></div></dl></div></details>').join('')+(filtered.length?'':'<p class="workspace-empty">此筛选下没有题目。</p>')+'</div>';
  }
  function archive(r,defs,evidence) {
    const arts=r.artifacts||{};
    return '<div class="section-top"><div><div class="kicker">逐来源记录</div><h2>检测来源归档</h2></div><span class="muted">'+r.sources.length+' 个来源</span></div><div class="archive-list">'+r.sources.map(id=>{
      const src=defs.find(x=>x.id===id),a=arts[id],e=evidence(src,r);
      return '<div class="archive-row"><span class="ml-source-icon '+h(src.tone)+'">'+icon(src.icon)+'</span><div><b>'+h(src.name)+'</b><small>'+h(a?a.origin+' · '+a.recordId:src.kind+' · '+e[2])+'</small></div><span>'+h(a?a.verdict:e[0])+'</span>'+(a?artifactBtn(id):'<details class="local-evidence"><summary>本地证据</summary><span>'+h(e[1])+'</span></details>')+'</div>';
    }).join('')+'</div>';
  }
  function bind(root,record,draw) {
    root.addEventListener('click',event=>{
      const b=event.target.closest('button');if(!b)return;
      if(b.dataset.reportView){view=b.dataset.reportView;draw();}
      if(b.hasAttribute('data-review-questions')){view='questions';filter='issues';draw();}
      if(b.dataset.qfilter){filter=b.dataset.qfilter;draw();}
      if(b.dataset.raw)openArtifact(record(),b.dataset.raw);
      if(b.dataset.downloadRaw){
        const a=record().artifacts[b.dataset.downloadRaw];
        download(b.dataset.downloadRaw+'-'+record().number+'.json',JSON.stringify(a.raw??a.transport,null,2));
      }
      if(b.dataset.studio==='report-export'){
        const r=record();
        download('ModelLens-'+r.number+'.json',JSON.stringify({demo:true,report:r},null,2));
      }
    });
  }
  return {freeze,stats,redact,safeUrl,tabs,summary,reasoning,questionList,archive,artifactBtn,reviewQueue,bind,
    view:()=>view,reset:()=>{view='overview';filter='all';}};
})();
