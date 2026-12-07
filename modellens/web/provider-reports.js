'use strict';

window.ProviderReports = (() => {
  const {h, icon} = LensUI;
  const {badge, detail, facts, fmt, outside, raw, sub, table, time} = RunUI;
  const providers = {
    bazaar: ['渠道与协议', 'radar'], evalscope: ['基准评测', 'chart-column'],
    modeltrace: ['模型指纹', 'fingerprint'], cctest: ['渠道鉴定', 'scan-line'], testllm: ['模型检测', 'scan-search']
  };
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const list = v => Array.isArray(v) ? v : [];
  const numeric = v => typeof v === 'number' && Number.isFinite(v);
  const ratio = v => numeric(v) && v >= 0 && v <= 1;
  const percent = v => v.toLocaleString('zh-CN', {style:'percent', maximumFractionDigits:2});
  const scalar = v => ['string','number','boolean'].includes(typeof v) ? String(v) : '';
  const translate = (map,v) => typeof v==='string' && Object.hasOwn(map,v) ? map[v] : scalar(v);
  const presentFacts = pairs => facts(pairs.filter(([,v]) => scalar(v) !== ''));
  const progress = (v,label) => ratio(v) ? '<progress aria-label="'+h(label)+'" max="1" value="'+v+'"></progress>' : '';
  const gauge = (label,value,fraction) => '<span class="provider-measure"><span>'+h(label)+'</span><b>'+h(value)+'</b>'+
    progress(fraction,label)+'</span>';
  const messageList = values => '<ul class="source-notes">'+values.map(v => '<li>'+h(v)+'</li>').join('')+'</ul>';

  function generic(rawValue, verdict) {
    const pairs = [];
    const groups = [];
    function preview(value) {
      if (Array.isArray(value)) return value.length+' 条记录';
      if (record(value)) return Object.keys(value).length+' 个字段';
      const text = scalar(value);
      return text.length > 320 ? text.slice(0,320)+'…' : text || '未上报';
    }
    function collect(value, path, depth) {
      if (pairs.length >= 24) return;
      if (record(value) && depth < 2) {
        for (const [key,entry] of Object.entries(value)) collect(entry, path ? path+' / '+key : key, depth+1);
        return;
      }
      pairs.push([path || '内容',preview(value)]);
      if (Array.isArray(value) && value.length && groups.length<6) {
        const rows = value.slice(0,25);
        const fields = rows.every(record) ? [...new Set(rows.flatMap(Object.keys))].slice(0,6) : [];
        const grid = fields.length ? table(fields,rows.map(r=>fields.map(k=>h(preview(r[k]))))) :
          table(['序号','值'],rows.map((r,i)=>[String(i+1),h(preview(r))]));
        groups.push(detail((path || '记录')+' · '+rows.length+' / '+value.length,grid));
      }
    }
    if (rawValue != null) collect(rawValue,'',0);
    return {headline:scalar(verdict) || '来源结果', body:(pairs.length ? table(['字段','返回值'],pairs.map(row=>row.map(h))) : '')+groups.join('')};
  }

  const probeTypes = {
    pass:'通过', fail:'未通过', warn:'提示', observe:'观察项', error:'执行错误', other:'其他状态'
  };
  function probeType(item) {
    if (item.error || ['error','failed','timeout'].includes(item.status)) return 'error';
    if (['skipped','pending','running','cancelled'].includes(item.status)) return 'other';
    if (item.neutral === true) return 'observe';
    if (item.passed === true) return 'pass';
    if (item.passed === false) return 'fail';
    return item.passed === 'warning' ? 'warn' : 'other';
  }
  function bazaar(data, storedVerdict) {
    const assessment = data.identityAssessment || {};
    const verdict = assessment.verdict;
    const state = record(verdict) ? verdict.status : scalar(verdict) || assessment.status;
    const names = {ambiguous:'身份归因不明确', match:'身份匹配', mismatch:'身份不匹配', inconclusive:'证据不足'};
    const items = list(data.items).filter(record);
    if (!state && !items.length && !numeric(data.score)) return generic(data,storedVerdict);
    const counts = new Map();
    const groups = new Map();
    for (const item of items) {
      const type = probeType(item);
      counts.set(type,(counts.get(type) || 0)+1);
      const group = scalar(item.group) || '其他';
      if (!groups.has(group)) groups.set(group,[]);
      groups.get(group).push(item);
    }
    const distribution = Object.keys(probeTypes).filter(k => counts.has(k));
    let offset = 0;
    const bar = '<svg class="probe-strip" aria-hidden="true" viewBox="0 0 '+(items.length || 1)+' 1" preserveAspectRatio="none">'+distribution.map(k => {
      const start=offset;
      offset+=counts.get(k);
      return '<rect class="part-'+k+'" x="'+start+'" width="'+counts.get(k)+'" height="1"/>';
    }).join('')+'</svg>';
    const legend = '<div class="probe-legend">'+distribution.map(k =>
      '<span><i class="part-'+k+'"></i>'+probeTypes[k]+' <b>'+counts.get(k)+'</b></span>').join('')+'</div>';
    const measure = items.length ? '<span class="provider-measure"><span>探针分布</span><b>'+items.length+' 项</b>'+bar+'</span>' : '';
    let body = presentFacts([['上报身份族',assessment.predictedFamily],['身份判定置信等级',
      translate({low:'低',medium:'中',high:'高'},verdict?.confidence)],
      ['供应方得分',numeric(data.score) ? fmt(data.score)+(numeric(data.scoreMax)?' / '+fmt(data.scoreMax):'') : null]]);
    const reasons = list(verdict?.reasoning).filter(v=>typeof v==='string');
    if (reasons.length) body += '<h3>判定依据</h3>'+messageList(reasons);
    const flags = [...list(assessment.riskFlags),...list(data.warnings).map(w=>record(w)?w.label:w)].filter(v=>typeof v==='string');
    if (flags.length) body += detail('风险提示 · '+flags.length,messageList(flags));
    if (items.length) body += '<h3>探针结果</h3>'+legend;
    const groupNames = {identity:'身份', submodel:'子型号', security:'安全', integrity:'完整性'};
    for (const [group,groupItems] of groups) {
      body += detail(translate(groupNames,group)+' · '+groupItems.length+' 项',
        table(['探针','结果','来源说明'],groupItems.map(item => {
          const type = probeType(item);
          const result = type==='other' ? scalar(item.status) || probeTypes.other : probeTypes[type];
          return [h(scalar(item.label) || scalar(item.probeId)),h(result),h(scalar(item.error) || scalar(item.passReason) || '未上报')];
        })));
    }
    return {headline:translate(names,state) || '探针结果',measure,body};
  }

  function evalScopeDatasets(data) {
    return record(data.result) && Array.isArray(data.result.metrics) ? [data.result] :
      record(data.result) ? Object.values(data.result) : list(data.result);
  }
  function evalScope(data) {
    const metrics = [];
    for (const dataset of evalScopeDatasets(data).filter(record)) {
      for (const metric of list(dataset.metrics).filter(record)) {
        const semantics = metric.semantics || {};
        const name = scalar(semantics.metric_name) || scalar(metric.identity?.name) || '指标';
        const score = metric.score;
        const isPercent = semantics.display_kind==='percent' || (!semantics.display_kind && name.toLowerCase()==='accuracy');
        const fraction = isPercent && ratio(score) && (semantics.display_multiplier ?? 100)===100 ? score : null;
        let value = '未上报';
        if (numeric(score)) value = fraction != null ? percent(fraction) :
          fmt(score*(numeric(semantics.display_multiplier)?semantics.display_multiplier:1))+(scalar(semantics.display_unit) || '');
        metrics.push({dataset:scalar(dataset.dataset_pretty_name) || scalar(dataset.dataset_name) || scalar(dataset.name),
          name,value,fraction,count:metric.num ?? dataset.num,correct:metric.num_correct, primary:
          !!metric.identity?.name && metric.identity.name===dataset.primary_metric_identity?.name &&
          metric.identity.aggregation===dataset.primary_metric_identity?.aggregation});
      }
    }
    const main = metrics.find(m=>m.primary) || metrics[0];
    if (!main) {
      const fallback = generic(data.result ?? data, '基准评测结果');
      if (typeof data.table === 'string') {
        const lines = data.table.trim().split(/\r?\n/);
        const cells = line => line.trim().replace(/^\||\|$/g,'').split('|').map(v=>v.trim());
        if (lines.length>=3 && cells(lines[1]).every(v=>/^:?-+:?$/.test(v))) {
          fallback.body = table(cells(lines[0]),lines.slice(2).map(line=>cells(line).map(h)));
        }
      }
      return fallback;
    }
    return {headline:[main.dataset,main.name,main.value].filter(Boolean).join(' · '),
      measure:numeric(main.correct) && numeric(main.count) ? gauge('答对 / 样本',fmt(main.correct)+' / '+fmt(main.count),
        main.count>0 ? main.correct/main.count : null) : gauge(main.name,main.value,main.fraction),
      body:table(['数据集','指标','样本数','正确数','得分'],metrics.map(m=>[
        h(m.dataset),h(m.name),h(fmt(m.count)),h(fmt(m.correct)),h(m.value)]))};
  }

  function modelTrace(data, storedVerdict) {
    if (!data.decision && !Array.isArray(data.results)) return generic(data,storedVerdict);
    const name = scalar(data.accepted_model_name) || scalar(data.accepted_model);
    const headline = data.decision==='accept' ? ['接受归因',name].filter(Boolean).join(' · ') :
      translate({reject:'拒绝归因',insufficient:'样本不足'},data.decision) || '指纹结果';
    const candidates = list(data.results).filter(record).slice(0,5);
    const test = data.api_test || {};
    let body = presentFacts([['首选候选',data.prediction_name || data.prediction],['候选家族',data.family_prediction_name],
      ['有效采样',data.used_outputs],['收到 / 尝试',numeric(test.received) && numeric(test.attempted) ? test.received+' / '+test.attempted : null],
      ['未知模型概率',ratio(data.unknown_probability)?percent(data.unknown_probability):null],['参考库型号数',data.bank?.model_count]]);
    if (data.reject_reason_zh || data.reject_reason) body += '<p class="callout notice-warn">'+h(scalar(data.reject_reason_zh || data.reject_reason))+'</p>';
    if (candidates.length) body += '<h3>候选排名 · 前 '+candidates.length+' 名</h3><ol class="provider-ranks">'+candidates.map(c=>
      '<li><span>'+h(scalar(c.display_name) || scalar(c.model))+'</span>'+progress(c.probability,'候选概率')+
      '<b>'+h(ratio(c.probability)?percent(c.probability):'未上报')+'</b></li>').join('')+'</ol>';
    return {headline,measure:ratio(data.probability)?gauge('首选候选概率',percent(data.probability),data.probability):'',body};
  }

  function ccTest(data) {
    const result = record(data.result) ? data.result : data;
    const verdict = result.verdictKey ?? data.verdictKey;
    const name = translate({official:'官方直连',official_flawed:'官方渠道有异常',unofficial:'非官方中转',
      reversed:'疑似逆向渠道',not_claude:'未识别为 Claude'},verdict);
    const view = generic(result,name || result.verdict || '渠道检测结果');
    if (numeric(result.score)) view.measure = gauge('来源评分',fmt(result.score)+' / 100',result.score/100);
    return view;
  }
  function testLLM(data, storedVerdict) {
    if (!record(data.engines)) return generic(data,storedVerdict);
    const engines=data.engines;
    const mode=translate({standard:'标准检测',source:'来源检测',iq:'智商检测',cache:'缓存率检测',think:'思考与签名检测'},data.mode);
    const verdict=translate({passed:'通过',marginal:'部分匹配',failed:'未通过'},data.verdict);
    const readings=[['检测模式',mode],['检测型号',data.model]];
    let headline=verdict || '来源未给出判定', measure='';
    if (data.mode==='iq') {
      const iq=engines.iq || {};
      headline=scalar(iq.level_label) || '未取得推理等级';
      if (numeric(iq.duration)) readings.push(['推理耗时',fmt(iq.duration)+' 秒']);
      readings.push(['推理结果',iq.detail]);
    } else if (data.mode==='cache') {
      const cache=engines.cache || {};
      const rate=n=>numeric(n) && n>=0 && n<=100?fmt(n)+'%':null;
      headline=cache.total===0?'未取得缓存样本':cache.supported===false?'未上报缓存用量':'缓存率检测';
      if (cache.supported && cache.total>0) {
        readings.push(['请求命中率',rate(cache.request_hit_rate)],['token 命中率',rate(cache.hit_rate)],
          ['缓存读取 token',cache.cache_read_tokens]);
        if (rate(cache.hit_rate)) measure=gauge('token 命中率',rate(cache.hit_rate),cache.hit_rate/100);
      }
      readings.push(['来源说明',cache.detail]);
    } else if (data.mode==='think') {
      const think=engines.think || {};
      const detected=value=>typeof value==='boolean'?(value?'检出':'未检出'):null;
      headline=detected(think.has_signature)?'签名'+detected(think.has_signature):'未上报签名结果';
      readings.push(['思考内容',detected(think.has_thinking)],['思考文本字数',think.thinking_len],['签名字节数',think.signature_len],['来源说明',think.detail]);
    } else {
      if (numeric(data.score) && data.score>=0 && data.score<=100) measure=gauge('平台评分',fmt(data.score)+' / 100',data.score/100);
      if (data.mode==='source') {
        headline=scalar(engines.origin?.reverse_source) || scalar(engines.origin?.backend) || '未取得后端来源';
        readings.push(['平台判定',verdict],['后端渠道',engines.origin?.backend]);
      }
    }
    let body=presentFacts(readings);
    const flags=list(engines.origin?.spoofing_flags).filter(value=>typeof value==='string');
    if (flags.length) body+=detail('来源异常提示',messageList(flags));
    const rows=[
      ...list(engines.fingerprint?.detectors).filter(record).map(d=>[d.name,translate({ok:'通过',warn:'提示',fail:'未通过'},d.status),d.detail]),
      ...list(engines.behavior?.dimensions).filter(record).map(d=>[d.name,translate({low:'低风险',medium:'中风险',high:'高风险'},d.risk),d.finding])
    ];
    if (rows.length) body+=detail('指纹与行为证据 · '+rows.length+' 项',table(['检测项','结果','来源说明'],rows.map(row=>row.map(v=>h(scalar(v))))));
    return {headline,measure,body};
  }
  const readers = {bazaar,evalscope:evalScope,modeltrace:modelTrace,cctest:ccTest,testllm:testLLM};
  function importedKind(data) {
    if (!record(data)) return '';
    if (data.identityAssessment && Array.isArray(data.items)) return 'bazaar';
    if (data.decision && Array.isArray(data.results) && (data.api_test || ['accept','reject','insufficient'].includes(data.decision))) return 'modeltrace';
    if (data.result && typeof data.table==='string' && data.task_id) return 'evalscope';
    if (data.verdictKey && data.taskId) return 'cctest';
    if (evalScopeDatasets(data).some(row=>record(row) && Array.isArray(row.metrics) &&
      (row.dataset_name || row.dataset_pretty_name || row.primary_metric_identity))) return 'evalscope';
    return '';
  }
  function sourcePanel(source, out, imported=false) {
    const data = out.raw;
    const kind = imported ? importedKind(data) : source.kind;
    const [label,glyph] = Object.hasOwn(providers,kind) ? providers[kind] : [imported?'手动附加':'检测服务','network'];
    const unavailable = !imported && ['pending','running','cancelled','failed','interrupted'].includes(out.state);
    const view = !unavailable && record(data) && Object.hasOwn(readers,kind) ? readers[kind](data,out.verdict) : generic(data,out.verdict);
    const stateTitles = {pending:'等待执行',running:'等待来源结果',failed:'检测请求失败',cancelled:'检测已取消',interrupted:'执行已中断'};
    const headline = unavailable ? stateTitles[out.state] : view.headline;
    const key = (imported?'import-':'source-')+source.id;
    const browser=!imported && (source.execution==='browser' || out.execution==='browser');
    const status = imported ? '<span class="micro">手动附加</span>' : badge(out.state);
    const summary = '<summary><span class="provider-name">'+icon(glyph)+'<span><b>'+h(source.name)+'</b><small>'+h(label)+'</small></span></span>'+
      '<span class="provider-verdict">'+h(headline)+'</span><span class="provider-graphic">'+(unavailable?'':view.measure || '')+'</span>'+
      '<span class="provider-toggle">'+status+icon('chevron-right')+'</span></summary>';
    const provenance = presentFacts([['执行位置',browser?'当前浏览器':null],['上游 Git 提交',out.snapshot],['指纹库 SHA-256',out.bankHash],
      ['来源地址',source.url],['外部任务 ID',out.remoteId || out.providerTaskId],
      ['来源状态',scalar(out.remoteStatus) || scalar(data?.status)], [imported?'附加时间':'提交时间',(out.submittedAt || out.time)?time(out.submittedAt || out.time):null]]);
    const error = out.error ? '<p class="callout notice-warn">'+h(scalar(out.error))+'</p>' : '';
    const annotation = imported && out.verdict && out.verdict!==headline ? '<p>'+h(scalar(out.verdict))+'</p>' : '';
    return '<details class="provider-panel" data-evidence="'+h(key)+'" data-section="'+h(source.id)+'">'+summary+'<div class="provider-body">'+
      error+annotation+view.body+provenance+(browser && out.attempts?.length?detail('逐次采样',table(['次数','解析整数','预期整数','结果'],out.attempts.map((a,i)=>
        [i+1,h(a.parsed),h(a.expected),h(a.error || (a.valid?'有效':'不足'))]))):'')+outside(out.url,'第三方原报告')+raw(data,imported?'导入的原始结果':browser?'查看本地比对结果':'查看第三方原始结果')+'</div></details>';
  }
  function section(sources,results,imports) {
    const local=sources.filter(s=>s.execution==='browser');
    const panels = sources.filter(s=>s.execution!=='browser').map(s=>sourcePanel(s,results[s.id]));
    imports.forEach((item,index)=>panels.push(sourcePanel({id:String(index),name:item.name},item,true)));
    const sectionOf=(name,rows)=>rows.length?'<section class="provider-section">'+sub(name,'<small>'+rows.length+' 份结果</small>')+rows.join('')+'</section>':'';
    return sectionOf('浏览器指纹检测',local.map(s=>sourcePanel(s,results[s.id])))+sectionOf('第三方检测',panels);
  }
  return {section,importedKind};
})();
