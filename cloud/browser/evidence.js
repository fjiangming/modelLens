'use strict';

window.RunUI = (() => {
  const {h, icon, formatPrompt} = LensUI;
  const labels = {queued:'排队中',running:'检测中',done:'已完成',pending:'等待中',partial:'部分完成',
    awaiting_keys:'等待浏览器密钥',interrupted:'已中断',failed:'失败',cancelled:'已取消',correct:'正确',wrong:'错误',missing:'未作答',
    unscored:'未判分',error:'请求失败',pass:'通过',mismatch:'有差异',unavailable:'未上报'};
  const stages = {reasoning:['题库作答','brain-circuit'],cache:['缓存命中','layers-3'],
    fingerprint:['Dubias','fingerprint'],fingerpoint:['Fingerpoint','list-checks'],rewrite:['提示词注入迹象','scan-text'],performance:['可用性与延迟','timer']};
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
  const facts = pairs => pairs.length ? `<dl class="compact-dl">${pairs.map(([k,v])=>`<div><dt>${h(k)}</dt><dd>${h(v ?? '未上报')}</dd></div>`).join('')}</dl>` : '';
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
        ['上报覆盖',(v.reported ?? 0)+' / '+spec.rounds],['读缓存 token',fmt(v.readTokens)],
        v.medianTTFT!=null?['首文本中位数',fmt(v.medianTTFT)+' ms']:['复读耗时中位数',v.medianLatency==null?'未上报':fmt(v.medianLatency)+' ms']])+
        (v.rounds||[]).map(r=>detail('第 '+r.round+' 轮 · '+(r.read?.cachedTokens==null?'未上报':fmt(r.read.cachedTokens)+' 个缓存 token'),
          '<b>预热</b>'+reply(r.warmup)+(r.read?'<b>复读</b>'+reply(r.read):'<p>预热未完成</p>'))).join('');
    }).join('')).join('');
  }
  const snapshotFacts=out=>!out.snapshot?'':detail('指纹库与算法版本',facts([
    ['执行位置','当前浏览器'],['指纹库快照 SHA-256',out.snapshot],['参考库日期',out.builtAt],['SDK',out.sdk],
    ...(out.dataVersion?[['lmfpd-data',out.dataVersion],['收录型号',out.modelCount]]:[]),
    ...(out.sdkHash?[['SDK SHA-256',out.sdkHash]]:[]),...(out.detectorHash?[['检测数据 SHA-256',out.detectorHash]]:[])]));
  const ranking=rows=>rows?.length?table(['候选型号','家族','排名分','库内概率'],rows.map(x=>[h(x.display_name||x.model),h(x.family_name||x.family),fmt(x.score),x.probability==null?'未校准':pct(x.probability)])):'';
  const fingerprintSamples=samples=>samples.map((x,i)=>detail('采样 '+(i+1)+' · 目标 '+x.expectedCount+' 个整数',raw(x.prompt,'采样提示词')+reply(x))).join('');
  function fingerprint(out,spec) {
    if (out.mode==='fingerpoint') return fingerpoint(out);
    return snapshotFacts(out)+
      sides(spec).map(([s,name])=>{
        const v=out[s]; if(!v)return '';
        const a=v.analysis;
        return `<h3>${name} · ${h(v.verdict)}</h3>`+
          facts([['声称型号已收录',v.covered?'是':'否'],['家族候选',a.family_prediction_name || '未判定'],['有效样本',a.used_outputs+' / '+v.samples.length],
            ['库内首选',a.results?.length?a.prediction_name:'未判定'],['库内概率',a.probability==null?'未校准':pct(a.probability)],['SDK 判定',a.decision]])+
          ranking(a.results)+raw(a.diagnostics,'样本有效性')+fingerprintSamples(v.samples);
      }).join('');
  }
  const fpDecisions={scored:'已提供候选',partial:'有效样本不足，仅列排名',unscorable:'无法评分',not_model:'数字序列特征异常',
    candidate_match:'末轮候选与所填型号相符',candidate_differs:'末轮候选与所填型号不同'};
  function fingerpoint(out) {
    const rounds=out.rounds || [], planned=out.parameters?.rounds, count=out.parameters?.count;
    const last=rounds.find(r=>r.round===planned)?.analysis, method=out.comparison?.method;
    const methods={exact_id:'参考库模型 ID 一致',reference_name:'参考库显示名称一致',version_separator:'数字版本分隔符等价',
      combined_reference:'参考库明确列出的联合候选',ambiguous:'所填名称对应多个候选',different:'首选候选名称不同',unavailable:'缺少可核对的完整排名'};
    const headline=method==='ambiguous'?'候选名称有歧义':fpDecisions[out.verdictKey] || '尚无末轮结论';
    const valid=rounds.reduce((sum,r)=>sum+(r.analysis?.used_outputs ?? 0),0);
    const attempts=rounds.reduce((sum,r)=>sum+r.samples.length,0);
    const summary=facts([['所填型号',out.requestedModel],['末轮首选',last?.results?.length?(last.prediction_name || last.prediction):'未取得'],
      ['核对依据',methods[method] || '末轮尚未完成'],['有效样本 / 已请求',valid+' / '+attempts],
      ['末轮库内概率',last?.probability==null?'未校准':pct(last.probability)]]);
    const notes=[out.comparison?.listed===false?'参考库未找到所填名称。自定义别名需结合实际模型 ID 复核。':'',
      out.comparison?.combined_candidate?'参考库将多个名称列为同一候选，无法进一步区分。':'',
      '概率只反映参考库已收录模型之间的相对可能性。'].filter(Boolean).map(h).join(' ');
    const overview=rounds.length?table(['轮次','有效 / 计划样本','首选候选','评分状态'],rounds.map(r=>[h(r.round),
      h((r.analysis?.used_outputs ?? '待判')+' / '+count),h(r.analysis?.results?.length?r.analysis.prediction_name:'未取得'),
      h(fpDecisions[r.analysis?.decision] || '未完成')])):'';
    const evidence=rounds.map(r=>detail('第 '+r.round+' 轮 · 采样与排名',
      fingerprintSamples(r.samples)+ranking(r.analysis?.results)+raw(r.analysis,'本轮完整评分'))).join('');
    return '<h3>'+h(headline)+'</h3>'+summary+'<p class="muted">'+notes+'</p>'+overview+evidence+snapshotFacts(out);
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
  const renderers={reasoning,cache,fingerprint,fingerpoint,rewrite,performance};
  function renderReport(run,fingerprintMethods) {
    const {spec,results}=run;
    const sources=spec.sources.filter(s=>s.kind!=='rule' && Object.hasOwn(results,s.id));
    const sourceById=new Map(sources.map(s=>[s.id,s]));
    const name=s=>s==='fingerprint' && results[s]?.modeLabel?'Dubias · '+results[s].modeLabel:
      stages[s]?.[0] || spec.sources.find(x=>x.id===s)?.name || s;
    const count=Object.values(results).filter(v=>!['running','pending'].includes(v.state)).length;
    const reasoning=results.reasoning?.targetSummary, same=results.cache?.groups?.same?.target, fp=results.fingerprint?.target, rewrite=results.rewrite;
    const metrics=[
      reasoning && stat('推理正确率',pct(reasoning.scored?reasoning.correct/reasoning.scored:null),reasoning.correct+' 正确 / '+reasoning.scored+' 已判','brain-circuit'),
      same && stat('原样缓存命中率',pct(same.hitRatio),(same.reported??0)+' / '+spec.rounds+' 轮上报','layers-3'),
      fp && stat('Dubias 首选候选',fp.analysis.prediction_name && fp.analysis.results.length?fp.analysis.prediction_name:'证据不足',fp.verdict,'fingerprint'),
      rewrite && stat('格式异常样本',fmt(rewrite.abnormal),rewrite.verdict||'等待采样','scan-text')
    ].filter(Boolean);
    const head=title(spec.profile.name+' · 检测报告',
      action('expand-all','全部展开','chevrons-up-down',run.id)+
      action('collapse-all','全部收起','minimize-2',run.id)+
      action('export-report','导出可视化报告','file-down',run.id,true)+
      action('export-json','导出 JSON','download',run.id),run.id);
    const overview=`<div class="grades">${badge(run.state)} <span>${count} / ${spec.stages.length} 项已结束</span></div>`+(metrics.length?'<div class="strip outcome">'+metrics.join('')+'</div>':'')+
      facts([['待测型号',spec.profile.model],['连接协议',spec.profile.protocol],...(spec.baseline?[['对照',spec.baseline.name]]:[]),
        ['发起时间',time(run.created)],['最近更新',time(run.updated)],['随机种子',spec.seed]]);
    const entries=Object.entries(results);
    const isFingerprint=key=>(Object.hasOwn(fingerprintMethods,key) || key==='fingerpoint') &&
      (!sourceById.has(key) || sourceById.get(key).execution==='browser' || results[key].execution==='browser');
    const providerHtml=ProviderReports.section(sources.filter(s=>!isFingerprint(s.id)),results,run.imports || []);
    const fingerprints=entries.filter(([key])=>isFingerprint(key));
    const builtInKeys=entries.filter(([key])=>!isFingerprint(key) && !sourceById.has(key));
    const jumpItems=[...(fingerprints.length?[['fingerprints','模型指纹检测']]:[]),...(providerHtml?[['providers','第三方检测']]:[]),...builtInKeys.map(([key])=>[key,name(key)])];
    const jumpBar=jumpItems.length>1?`<nav class="report-jump" aria-label="报告章节导航"><span>章节直达</span>${jumpItems.map(([key,label])=>`<button type="button" class="jump-chip" data-jump-section="${h(key)}">${h(label)}</button>`).join('')}</nav>`:'';
    function renderStage([key,out]) {
      const content=Object.hasOwn(renderers,key)?renderers[key](out,spec):sourceEvidence(out,spec.sources.find(s=>s.id===key),spec);
      const duration=out.ended && out.started?Math.max(0,out.ended-out.started).toFixed(1)+' s':'';
      const glyph=stages[key]?.[1] || 'file-check-2';
      return `<details class="evidence-block" data-section="${h(key)}" open><summary>${icon(glyph)}${h(name(key))} ${badge(out.state)} <small class="micro">${h(duration)}</small></summary>${out.error?'<p class="callout notice-warn">'+h(out.error)+'</p>':''}${content}</details>`;
    }
    const shared=results.fingerpoint?.sharedFirstRound && results.fingerprint?.target;
    const fingerprintHtml=fingerprints.length?'<section class="provider-section" data-jump-target="fingerprints">'+sub('模型指纹检测','<small>'+fingerprints.length+' 项方法</small>')+
      (shared?'<p class="muted">Dubias 与 Fingerpoint 共用指纹库和首轮采样。Fingerpoint 的型号核对取自第 3 轮。</p>':'')+
      fingerprints.map(entry=>sourceById.has(entry[0])?ProviderReports.sourcePanel(sourceById.get(entry[0]),entry[1]):renderStage(entry)).join('')+'</section>':'';
    return head+overview+jumpBar+
      fingerprintHtml+(providerHtml?'<div data-jump-target="providers">'+providerHtml+'</div>':'')+
      detail('检测配置与题库版本',raw({连接:spec.profile.url,对照:spec.baseline?.url,抽题数:spec.limit,轮次:spec.rounds,前缀块数:spec.blocks,输出上限:spec.maxTokens,题库:spec.banks,Dubias:results.fingerprint?.parameters && {模式:results.fingerprint.modeLabel,...results.fingerprint.parameters},Fingerpoint:results.fingerpoint?.parameters,EvalScope:spec.evalscope,TestLLM:spec.testllm},'任务快照'))+builtInKeys.map(renderStage).join('');
  }
  return {time,fmt,badge,outside,sub,raw,facts,table,detail,renderReport};
})();
