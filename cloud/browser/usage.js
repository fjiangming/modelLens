import {dubiasReview,testllmModes} from '../catalog.mjs';
import {cacheLengths,questionPrompt,sampling} from './sampling.js';
import bazaarReference from '../data/bazaar-estimate.json' with {type:'json'};
import cctestReference from '../data/cctest-estimate.json' with {type:'json'};


const add=(a,b)=>[a[0]+b[0],a[1]+b[1]];
const scale=(amount,perCall)=>[amount[0]*perCall[0],amount[1]*perCall[1]];
const valid=(number,min,max)=>Number.isSafeInteger(number) && number>=min && number<=max;
function workload(id,calls,input,output,note) {
  return {id,input:scale(calls,input),output:scale(calls,output),note};
}
// Planning assumptions per TestLLM job, not provider-reported token counts.
// Each entry sizes upstream calls and text tokens per call; cache includes repeated prompt input.
const testllmBudgets={
  standard:{calls:[4,10],input:[64,320],output:[24,256]},
  source:{calls:[6,14],input:[80,384],output:[32,384]},
  iq:{calls:[1,2],input:[120,600],output:[256,4096]},
  cache:{calls:[3,8],input:[2048,8192],output:[8,128]},
  think:{calls:[1,2],input:[64,384],output:[256,4096]}
};

function totalRange(rows,field) {
  return rows.reduce((sum,row)=>add(sum,row[field]),[0,0]);
}

function testllmUsage(requested) {
  const modes=[...new Set(requested ?? ['standard'])];
  if (!modes.length) return {id:'testllm',note:'请至少选择一种检测模式。'};
  if (modes.some(mode=>!Object.hasOwn(testllmBudgets,mode)))
    return {id:'testllm',note:'请选择有效的 TestLLM 检测模式。'};
  const parts=modes.map(mode=>{
    const budget=testllmBudgets[mode];
    return workload(mode,budget.calls,budget.input,budget.output,testllmModes[mode].label);
  });
  return {id:'testllm',input:totalRange(parts,'input'),output:totalRange(parts,'output'),parts,
    note:parts.map(part=>part.note).join('、')+'，共提交 '+parts.length+' 个任务。平台检测免费，模型用量按各模式的工作量估算。'};
}
function promptTokens(text) {
  let ascii=0, unicode=0;
  for (const ch of text) {
    if (ch.codePointAt(0)<128) ascii++;
    else unicode++;
  }
  return [Math.ceil(ascii/5+unicode*0.65)+5,Math.ceil(ascii/2.5+unicode*2)+15];
}

function stageUsage(id,config) {
  const {questions,rounds}=config;
  if (id==='reasoning') {
    if (!questions?.length) return {id,note:config.questionIssue || '请选择题库。'};
    const input=questions.reduce((sum,q)=>add(sum,promptTokens(questionPrompt(q.text))),[0,0]);
    const counts=new Map();
    for (const q of questions) if (q.bankTitle) counts.set(q.bankTitle,(counts.get(q.bankTitle) || 0)+1);
    const sources=Array.from(counts,([title,count])=>title+' '+count+' 题').join('、');
    return {id,input,output:scale([questions.length,questions.length],[4,sampling.maxTokens]),
      note:'合并去重后实际抽取 '+questions.length+' 题，每题一次。'+sources};
  }
  if (['cache','rewrite','performance'].includes(id) && !valid(rounds,1,12)) return {id,note:'轮次需为 1 至 12 的整数。'};
  switch (id) {
    case 'cache': {
      const calls=sampling.cacheGroups.length*2*rounds;
      const blocks=config.blocks ?? sampling.blocks;
      if (!cacheLengths.includes(blocks)) return {id,note:'请选择缓存前缀长度。'};
      // Eight hex digits plus a space typically take several tokens, unlike ordinary prose.
      return workload(id,[calls,calls],[blocks*4+10,blocks*8+20],[1,sampling.cacheMax],
        rounds+' 轮 × 3 组 × 2 次，共 '+calls+' 次。每次 '+blocks.toLocaleString('en-US')+' 块前缀，含预热与复读。');
    }
    case 'rewrite': return workload(id,[rounds,rounds],[22,75],[6,sampling.rewriteMax],rounds+' 轮固定回执，每轮一次。');
    case 'performance': return workload(id,[rounds,rounds],[22,52],[1,sampling.latencyMax],rounds+' 轮延迟采样，每轮一次。');
    case 'fingerprint': {
      const {label,rounds,samplesPerRound}=dubiasReview;
      const calls=samplesPerRound*rounds;
      const note=label+'，'+rounds+' 轮 × '+samplesPerRound+' 次，共 '+calls+' 次模型直连。';
      return workload(id,[calls,calls],[120,420],[580,1050],note);
    }
    case 'bazaar': {
      const medians=Object.values(bazaarReference);
      const range=index=>medians.map(row=>row[index]).sort((a,b)=>a-b);
      return workload(id,[1,1],range(0),range(1),'1 次免费提交。参考两款 Claude 公开样本的中位数，其他型号可能超出该区间。');
    }
    case 'cctest': {
      const {input,output,perRun,packCredits,packCents}=cctestReference;
      return workload(id,[1,1],input,output,'提交扣 '+perRun+' 次。套餐为 '+packCents/100+' 元 / '+
        packCredits.toLocaleString('zh-CN')+' 次，token 范围取自官网 FAQ。');
    }
    case 'testllm': return testllmUsage(config.testllmModes);
    case 'modeltrace':
      return workload(id,[3,6],[140,420],[610,4096],'目标为 3 份有效序列，最多直连模型 6 次，每次输出上限 4,096 token。');
    default: return {id,note:'服务用量待确认。'};
  }
}

export function estimateUsage(config) {
  const rows=config.stages.map(id=>stageUsage(id,config));
  const credits=config.stages.includes('cctest')?cctestReference.perRun:0;
  const complete=rows.every(row=>row.input && row.output);
  const input=complete?totalRange(rows,'input'):null;
  const output=complete?totalRange(rows,'output'):null;
  return {rows,credits,creditCostCny:credits*cctestReference.packCents/(100*cctestReference.packCredits),
    input,output,total:complete?add(input,output):null};
}

export function modelCost(usage,inputRate,outputRate) {
  if (!usage.total) return null;
  if (!usage.rows.length) return [0,0];
  if (![inputRate,outputRate].every(n=>Number.isFinite(n) && n>=0)) return null;
  return [0,1].map(i=>(usage.input[i]*inputRate+usage.output[i]*outputRate)/1_000_000);
}
