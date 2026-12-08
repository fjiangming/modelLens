import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis;
await import('../cloud/browser/report-ui.js');
await import('../cloud/browser/evidence.js');
await import('../cloud/browser/provider-reports.js');

function panel(kind,raw,state='done') {
  return ProviderReports.section([{id:'src',name:'Fixture',kind}],{src:{raw,state}},[]);
}

test('BazaarLink uses the final verdict and keeps neutral probes distinct from failed probes',()=>{
  const html=panel('bazaar',{identityAssessment:{status:'match',verdict:{status:'ambiguous',confidence:'low'}},
    items:[{group:'identity',passed:'warning',neutral:true},{group:'integrity',passed:false}]});
  assert.match(html,/身份归因不明确/);
  assert.match(html,/观察项 <b>1/);
  assert.match(html,/未通过 <b>1/);
  assert.doesNotMatch(html,/身份匹配|\[object Object\]/);
});

test('EvalScope preserves zeros, sample counts and the units of different metrics',()=>{
  const html=panel('evalscope',{result:{gsm:{dataset_pretty_name:'GSM8K',metrics:[
    {identity:{name:'accuracy'},num:42,num_correct:0,score:0},
    {identity:{name:'latency'},score:0.5,semantics:{display_kind:'number',display_unit:'s'}}]}}});
  assert.match(html,/GSM8K · accuracy · 0%/);
  assert.match(html,/0 \/ 42/);
  assert.match(html,/0.5s/);
  assert.doesNotMatch(html,/50%/);
});

test('rejected attribution retains the candidate only as a candidate',()=>{
  const html=panel('modeltrace',{decision:'reject',prediction_name:'candidate-A',probability:0.8,
    results:[{display_name:'candidate-A',probability:0.8}],reject_reason_zh:'样本不足'});
  assert.match(html,/拒绝归因/);
  assert.match(html,/首选候选概率/);
  assert.match(html,/样本不足/);
  assert.doesNotMatch(html,/接受归因/);
});

test('CCTest, unknown imports and failed returns keep their provenance and escaped evidence',()=>{
  assert.match(panel('cctest',{verdictKey:'unofficial',score:73}),/非官方中转/);
  assert.match(panel('webhook',{details:[{label:'检查 A',value:0}]}),/检查 A<\/td>/);
  assert.match(panel('modeltrace',{error:'HTTP 503'},'failed'),/检测请求失败/);
  const imported=ProviderReports.section([],{},[{name:'个人来源',raw:{note:'<img src=x>'},url:'javascript:test()'}]);
  assert.match(imported,/导入的原始结果/);
  assert.doesNotMatch(imported,/<img src=x>|href="javascript:/);
});

test('TestLLM renders the selected mode, reported zeroes and escaped vendor evidence',()=>{
  const render=(mode,engines)=>panel('testllm',{mode,score:0,verdict:'failed',engines});
  const report=render('source',{origin:{backend:'bedrock',reverse_source:'AWS Bedrock',spoofing_flags:['<img src=x>']},
    fingerprint:{detectors:[{name:'message_id',status:'ok',detail:'fixture evidence'}]}});
  assert.match(report,/AWS Bedrock/); assert.match(report,/fixture evidence/); assert.doesNotMatch(report,/<img src=x>/);
  assert.match(report,/0 \/ 100/);
  assert.match(render('iq',{iq:{level_label:'答对',duration:0}}),/0 秒/);
  assert.match(render('think',{think:{has_signature:false,has_thinking:true}}),/签名未检出/);
  assert.match(render('cache',{cache:{total:3,supported:true,request_hit_rate:0,hit_rate:0}}),/>0%</);
  assert.match(render('cache',{cache:{total:0,supported:false}}),/未取得缓存样本/);
});
