'use strict';

window.RunUI = (() => {
  const {h, icon, formatPrompt} = LensUI;
  const labels = {queued:'排队中',running:'检测中',done:'已完成',pending:'等待中',partial:'部分完成',
    awaiting_keys:'等待浏览器密钥',interrupted:'已中断',failed:'失败',cancelled:'已取消',correct:'正确',wrong:'错误',missing:'未作答',
    unscored:'未判分',error:'请求失败',pass:'通过',mismatch:'有差异',unavailable:'未上报'};
  const stages = {reasoning:['推理与编程','brain-circuit'],cache:['缓存命中','layers-3'],
    fingerprint:['模型指纹','fingerprint'],rewrite:['提示词注入迹象','scan-text'],performance:['可用性与延迟','timer']};
  const time = ts => ts ? new Date(ts*1000).toLocaleString('zh-CN',{hour12:false}) : '尚无记录';
  const fmt = n => typeof n==='number' && Number.isFinite(n) ? n.toLocaleString('zh-CN',{maximumFractionDigits:2}) : '未上报';
  const pct = n => typeof n==='number' && Number.isFinite(n) ? (n*100).toFixed(1)+'%' : '无有效样本';
  const badge = state => {
    const tone = ({done:'good',correct:'good',pass:'good',partial:'warn',awaiting_keys:'warn',mismatch:'warn',wrong:'bad',error:'bad',failed:'bad',running:'live',queued:'live'})[state] || '';
    return `<span class="tag ${tone}">${h(labels[state] || state)}</span>`;
  };
  function action(id, title, glyph, key='', primary=false) {
    return `<button type="button" class="ml-btn${primary?' ml-primary':''}" data-act="${h(id)}" data-key="${h(key)}">${icon(glyph)}${h(title)}</button>`;
  }
  function internal(key,title,glyph,primary=false) {
    return `<a class="ml-btn${primary?' ml-primary':''}" href="#${h(key)}">${icon(glyph)}${h(title)}</a>`;
  }
  function outside(url,title) {
    try {
      const u=new URL(url);
      if (!['http:','https:'].includes(u.protocol) || u.username || u.password) return '';
      return `<a class="ml-btn" href="${h(u.href)}" rel="noreferrer noopener" target="_blank">${icon('external-link')}${h(title)}</a>`;
    } catch { return ''; }
  }
  const title = (text,actions='',eyebrow='') => `<header class="workspace-title"><div>${eyebrow?'<div class="kicker">'+h(eyebrow)+'</div>':''}<h1>${h(text)}</h1></div><div class="button-row">${actions}</div></header>`;
  const sub = (text,extra='') => `<div class="subhead"><h2>${h(text)}</h2>${extra}</div>`;
  const stat = (name,val,foot,glyph) => `<div class="stat"><span class="stat-label">${icon(glyph)}${h(name)}</span><strong>${h(val)}</strong><span class="stat-foot">${h(foot)}</span></div>`;
  const raw = (value,label='原始结果') => value==null?'':`<details class="disclosure"><summary>${h(label)}</summary><pre>${h(typeof value==='string'?value:JSON.stringify(value,null,2))}</pre></details>`;
  const facts = pairs => `<dl class="compact-dl">${pairs.map(([k,v])=>`<div><dt>${h(k)}</dt><dd>${h(v ?? '未上报')}</dd></div>`).join('')}</dl>`;
  const table = (heads,rows) => `<div class="table-scroll"><table class="records"><thead><tr>${heads.map(t=>'<th scope="col">'+h(t)+'</th>').join('')}</tr></thead><tbody>${rows.map(cells=>'<tr>'+cells.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
  const sides = spec => spec.baseline ? [['target','待测'],['baseline','对照']] : [['target','待测']];
  const detail = (label,content) => `<details class="disclosure"><summary>${h(label)}</summary>${content}</details>`;
  function measured(v={}) {
    return facts([['总耗时',v.latencyMs==null?'未上报':fmt(v.latencyMs)+' ms'],['首次文本',v.ttftMs==null?'未上报':fmt(v.ttftMs)+' ms'],
      ['输入 token',fmt(v.inputTokens)],['读缓存 token',fmt(v.cachedTokens)],['输出 token',fmt(v.outputTokens)],['请求 ID',v.requestId]]);
  }
  function reply(v={}) {
    return (v.error?`<p class="callout notice-warn">${h(v.error)}</p>`:'')+
      `<pre class="raw-code">${h(v.text||'（无文本）')}</pre>`+measured(v);
  }
  function reasoning(out,spec) {
    const questions=new Map(spec.questions.map(q=>[q.bankKey+'/'+q.id,q]));
    const summaries=sides(spec).flatMap(([s,label])=>{
      const v=out[s+'Summary'];
      return v?[[label,pct(v.scored ? v.correct/v.scored : null),fmt(v.correct),fmt(v.wrong),v.scored+'/'+v.total,fmt(v.errors+v.missing+v.unscored)]]:[];
    });
    const rows=out.rows || [];
    const domains=new Map();
    for(const r of rows) {
      const name=questions.get(r.bankKey+'/'+r.id)?.bankTitle || r.bankKey;
      const counts=domains.get(name) || {target:[0,0],baseline:[0,0]};
      for(const [s] of sides(spec)){
        const status=r[s]?.grade?.status;
        if(['correct','wrong'].includes(status))counts[s][1]++;
        if(status==='correct')counts[s][0]++;
      }
      domains.set(name,counts);
    }
    return (summaries.length?table(['连接','正确率','正确','错误','已判 / 抽题','无分数'],summaries):'')+
      (out.sheets||[]).map(sheet=>detail('整卷作答 · '+sheet.bankKey,sides(spec).map(([s,label])=>sheet[s]?'<b>'+label+'</b>'+reply(sheet[s]):'').join(''))).join('')+
      (domains.size?table(['题库',...sides(spec).map(([,name])=>name+'正确 / 已判')],[...domains].map(([k,v])=>[h(k),...sides(spec).map(([s])=>v[s].join(' / '))])):'')+
      rows.map(r=>{
        const q=questions.get(r.bankKey+'/'+r.id);
        const body=sides(spec).map(([s,label])=>{
          const a=r[s];
          if(!a)return '';
          return `<div class="comparison"><b>${label}</b> ${badge(a.grade.status)} ${h(a.grade.detail||'')}${reply(a)}${a.grade.cases?table(['测试组','结果'],a.grade.cases.map(c=>[fmt(c.case),h(c.result)])):''}</div>`;
        }).join('');
        return detail(r.id+' · '+(q?.bankTitle||r.bankKey)+' · '+(labels[r.target?.grade?.status] || '等待中'),
          formatPrompt(q?.text||'')+raw(q?.answer,'参考答案')+body);
      }).join('');
  }
  function cache(out,spec) {
    const names={same:'缓存原样',head:'缓存改头',tail:'缓存改尾'};
    const meter=(v,label)=> typeof v==='number'?`<div class="meter"><progress max="1" value="${h(v)}" aria-label="${h(label)}"></progress><span>${pct(v)}</span></div>`:'未上报';
    const rows=Object.entries(out.groups||{}).flatMap(([key,values])=>sides(spec).filter(([s])=>values[s]).map(([s,side])=>{
      const v=values[s];
      const count=v.hits!=null && v.reported?'<small>'+fmt(v.hits)+' / '+fmt(v.reported)+' 次命中</small>':'';
      return [h(names[key]+' · '+side),meter(v.hitRatio,'请求命中率')+count,meter(v.tokenRatio,'缓存读取占输入比例'),(v.reported??0)+' / '+spec.rounds];
    }));
    const setup=spec.cacheSeed==null?'':facts([['缓存前缀',fmt(spec.blocks)+' 块'],['缓存对照种子',spec.cacheSeed]]);
    return setup+(rows.length?table(['实验组','请求命中率','缓存读取占输入','覆盖轮次'],rows):'')+Object.entries(out.groups||{}).map(([group,values])=>`<h3>${h(names[group])}</h3>`+sides(spec).map(([s,name])=>{
      const v=values[s];
      if(!v)return '';
      return '<b>'+name+'</b>'+facts([['读缓存命中率',pct(v.hitRatio)],['读缓存占输入',pct(v.tokenRatio)],
        ['上报覆盖',(v.reported ?? 0)+' / '+spec.rounds],['读缓存 token',fmt(v.readTokens)],['首文本中位数',v.medianTTFT==null?'未上报':fmt(v.medianTTFT)+' ms']])+
        (v.rounds||[]).map(r=>detail('第 '+r.round+' 轮 · '+(r.read?.cachedTokens==null?'未上报':fmt(r.read.cachedTokens)+' 个缓存 token'),
          '<b>预热</b>'+reply(r.warmup)+(r.read?'<b>复读</b>'+reply(r.read):'<p>预热未完成</p>'))).join('');
    }).join('')).join('');
  }
  function fingerprint(out,spec) {
    return facts([['固定快照',out.snapshot],['参考库日期',out.builtAt],['SDK',out.sdk],
      ...(out.sdkHash?[['SDK SHA-256',out.sdkHash]]:[]),...(out.detectorHash?[['检测数据 SHA-256',out.detectorHash]]:[])])+
      sides(spec).map(([s,name])=>{
        const v=out[s]; if(!v)return '';
        const a=v.analysis;
        return `<h3>${name} · ${h(v.verdict)}</h3>`+
          facts([['声称型号已收录',v.covered?'是':'否'],['家族候选',a.family_prediction_name || '未判定'],['有效样本',a.used_outputs+' / '+v.samples.length],
            ['库内首选',a.results?.length?a.prediction_name:'未判定'],['库内概率',a.probability==null?'未校准':pct(a.probability)],['SDK 判定',a.decision]])+
          (a.results?.length?table(['候选型号','家族','排名分','库内概率'],a.results.map(x=>[h(x.display_name||x.model),h(x.family_name||x.family),fmt(x.score),x.probability==null?'未校准':pct(x.probability)])):'')+
          raw(a.diagnostics,'样本有效性')+v.samples.map((x,i)=>detail('采样 '+(i+1)+' · 目标 '+x.expectedCount+' 个整数',raw(x.prompt,'采样提示词')+reply(x))).join('');
      }).join('');
  }
  function rewrite(out,spec) {
    return facts([['行为判定',out.verdict],['待测格式异常',out.abnormal],['对照正常、待测异常',out.pairedDifferences]])+
      (out.rounds||[]).map((r,i)=>detail('第 '+(i+1)+' 轮 · '+(r.label||'结构化输出'),raw(r.expected,'预期输出')+sides(spec).map(([s,label])=>r[s]?'<b>'+label+'</b> '+badge(r[s].matches==null?'error':r[s].matches?'pass':'mismatch')+reply(r[s]):'').join(''))).join('');
  }
  function sourceEvidence(out,src,spec) {
    if(src?.kind==='rule')return raw(src.prompt,'规则提示词')+facts([['判分方式',src.mode],['预期值',src.expected]])+sides(spec).map(([s,label])=>out[s]?'<b>'+label+'</b> '+badge(out[s].pass==null?'error':out[s].pass?'pass':'mismatch')+reply(out[s]):'').join('');
    return raw(out.raw,'原始结果');
  }
  function performance(out,spec) {
    return sides(spec).map(([s,label])=>{
      const v=out[s];if(!v)return '';
      const ms=n=>n==null?'未上报':fmt(n)+' ms';
      return '<h3>'+label+'</h3>'+facts([['请求成功',fmt(v.successful)+' / '+fmt(v.requested)],
        ['收到流式文本',fmt(v.streamed)],['首文本中位数',ms(v.medianTTFT)],['总耗时 P50',ms(v.p50)],['总耗时 P95',ms(v.p95)]])+
        (v.jsonResponses?'<p class="muted">'+fmt(v.jsonResponses)+' 次请求收到整包 JSON，仅计入总耗时。</p>':'')+
        v.samples.map((x,i)=>detail('请求 '+(i+1),reply(x))).join('');
    }).join('');
  }
  const renderers={reasoning,cache,fingerprint,rewrite,performance};
  function renderReport(run, {browser=false}={}) {
    const {spec,results}=run;
    const sources=spec.sources.filter(s=>s.kind!=='rule' && Object.hasOwn(results,s.id));
    const remoteIds=new Set(sources.map(s=>s.id));
    const name=s=>stages[s]?.[0] || spec.sources.find(x=>x.id===s)?.name || s;
    const live=['queued','running'].includes(run.state);
    const waiting=run.state==='awaiting_keys';
    const count=Object.values(results).filter(v=>!['running','pending'].includes(v.state)).length;
    const reasoning=results.reasoning?.targetSummary, same=results.cache?.groups?.same?.target, fp=results.fingerprint?.target, rewrite=results.rewrite;
    const metrics=[
      reasoning && stat('推理正确率',pct(reasoning.scored?reasoning.correct/reasoning.scored:null),reasoning.correct+' 正确 / '+reasoning.scored+' 已判','brain-circuit'),
      same && stat('原样缓存命中率',pct(same.hitRatio),(same.reported??0)+' / '+spec.rounds+' 轮上报','layers-3'),
      fp && stat('指纹首选候选',fp.analysis.prediction_name && fp.analysis.results.length?fp.analysis.prediction_name:'证据不足',fp.verdict,'fingerprint'),
      rewrite && stat('格式异常样本',fmt(rewrite.abnormal),rewrite.verdict||'等待采样','scan-text')
    ].filter(Boolean);
    const head=title(spec.profile.name+' · 检测报告',
      (waiting?action('resume','继续检测','play',run.id,true):'')+
      (live || waiting?action('cancel','取消任务','square',run.id):'')+(!browser && !live && !waiting && results.fingerprint?.target?.samples?.length?action('rescore','复核指纹','scan-search',run.id):'')+
      (browser?'':action('attach','附加来源','paperclip',run.id))+
      action('export-report','导出可视化报告','file-down',run.id)+
      (browser?action('export-json','导出 JSON','download',run.id):`<a class="ml-btn" href="/api/runs/${h(run.id)}/export" download>${icon('download')}导出 JSON</a>`),run.id);
    const overview=`<div class="grades">${badge(run.state)} <span>${count} / ${spec.stages.length} 项已结束</span></div>`+(metrics.length?'<div class="strip outcome">'+metrics.join('')+'</div>':'')+
      facts([['待测型号',spec.profile.model],['连接协议',spec.profile.protocol],['对照',spec.baseline?.name||'未设置'],
        ['发起时间',time(run.created)],['最近更新',time(run.updated)],['随机种子',spec.seed]]);
    const sections=Object.entries(results).filter(([key])=>!remoteIds.has(key)).map(([key,out])=>{
      const content=Object.hasOwn(renderers,key)?renderers[key](out,spec):sourceEvidence(out,spec.sources.find(s=>s.id===key),spec);
      const duration=out.ended && out.started?Math.max(0,out.ended-out.started).toFixed(1)+' s':'';
      return `<details class="evidence-block" data-section="${h(key)}" open><summary>${h(name(key))} ${badge(out.state)} <small class="micro">${h(duration)}</small></summary>${out.error?'<p class="callout notice-warn">'+h(out.error)+'</p>':''}${content}</details>`;
    }).join('');
    return head+(waiting?'<p class="callout notice-warn">服务已重启。「继续检测」会从当前浏览器读取密钥，继续剩余步骤或查询已提交的第三方任务。</p>':'')+
      (spec.replayOf?internal('report/'+spec.replayOf,'打开原始采样报告','history'):'')+overview+
      ProviderReports.section(sources,results,run.imports || [])+
      detail('检测配置与题库版本',raw({连接:spec.profile.url,对照:spec.baseline?.url,抽题数:spec.limit,轮次:spec.rounds,前缀块数:spec.blocks,输出上限:spec.maxTokens,题库:spec.banks,EvalScope:spec.evalscope,TestLLM:spec.testllm},'任务快照'))+sections;
  }
  return {time,fmt,pct,badge,stages,action,internal,outside,title,sub,stat,raw,facts,table,detail,renderReport};
})();
