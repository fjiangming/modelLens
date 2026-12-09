import {dubiasReview} from '../catalog.mjs';
import {sampling} from './sampling.js';
import {workerCall} from './worker-call.js';

const name=value=>typeof value==='string'?value.trim().toLowerCase():'';
const versionAlias=value=>name(value).replace(/(\d)\.(?=\d+(?:[.-]|$))/g,'$1-');

function combinedNames(candidate) {
  const parts=name(candidate.display_name).split('/');
  const prefix=/^[a-z][a-z0-9]*-/.exec(name(candidate.model))?.[0];
  const names=parts.map(name);
  if (!prefix || names.length<2 || names.includes('') || !names.some(part=>part.startsWith(prefix))) return [];
  return names.map(part=>/^\d/.test(part)?prefix+part:part);
}

// Fingerpoint v2 compares the last round's closed-set ranking. Exact IDs take precedence over aliases.
export function compareCandidate(analysis,requestedModel) {
  const requested=name(requestedModel), prediction=name(analysis?.prediction);
  const decision=analysis?.decision || 'unscorable';
  const comparison={version:2,method:'unavailable'};
  if (decision!=='scored' || !requested || !prediction) return {verdictKey:decision,comparison};
  const candidates=(analysis.results || []).filter(row=>name(row?.model));
  if (!candidates.some(row=>name(row.model)===prediction))
    candidates.push({model:prediction,display_name:analysis.prediction_name});
  const top=candidates.find(row=>name(row.model)===prediction);
  if (combinedNames(top).length) comparison.combined_candidate=true;
  const hits=candidates.map(row=>{
    let method;
    if (name(row.model)===requested) method='exact_id';
    else if (name(row.display_name)===requested) method='reference_name';
    else if ([row.model,row.display_name].some(value=>versionAlias(value)===requested)) method='version_separator';
    else if (combinedNames(row).some(value=>value===requested || versionAlias(value)===requested)) method='combined_reference';
    return {id:name(row.model),method};
  }).filter(hit=>hit.method);
  const preferred=['exact_id','reference_name'].find(method=>hits.some(hit=>hit.method===method));
  const matches=preferred?hits.filter(hit=>hit.method===preferred):hits;
  comparison.listed=matches.length>0;
  if (new Set(matches.map(hit=>hit.id)).size>1) return {verdictKey:'scored',comparison:{...comparison,method:'ambiguous'}};
  const match=matches.find(hit=>hit.id===prediction);
  comparison.method=match?.method || 'different';
  return {verdictKey:match?'candidate_match':'candidate_differs',comparison};
}

const hexDigest=/^[a-f0-9]{64}$/;
async function readVersion(signal) {
  const res=await fetch('/data/fingerprint/version.json',{signal,credentials:'omit',mode:'same-origin',redirect:'error'});
  if (!res.ok) throw Error('Dubias 指纹库版本读取失败，请刷新后重试。');
  const version=await res.json();
  if (![version.id,version.detectorHash,version.sdkHash].every(value=>typeof value==='string' && hexDigest.test(value)) ||
      typeof version.sdk!=='string' || !Array.isArray(version.models) || !version.models.length ||
      !version.models.every(model=>typeof model==='string' && model.length))
    throw Error('Dubias 指纹库版本清单无效。');
  return version;
}

async function collectRound(round,ctx,call) {
  const challenges=await call({op:'start',count:dubiasReview.samplesPerRound});
  if (!Array.isArray(challenges) || challenges.length!==dubiasReview.samplesPerRound ||
      challenges.some(c=>!c || typeof c.prompt!=='string' || !c.prompt || c.prompt.length>8000 ||
        !Number.isSafeInteger(c.expected_count) || c.expected_count<80 || c.expected_count>1000))
    throw Error('Dubias 采样挑战格式无效。');
  for (const challenge of challenges) {
    ctx.signal.throwIfAborted();
    const reply=await ctx.ask(challenge.prompt,{maxTokens:sampling.fingerprintMax,stream:true,verifySample:true});
    round.samples.push({...reply,prompt:challenge.prompt,expectedCount:challenge.expected_count});
    if (reply.error) {round.error=reply.error; break;}
  }
  round.analysis=await call({op:'score',outputs:challenges.map((challenge,i)=>({
    text:round.samples[i]?.text || '',expected_count:challenge.expected_count
  }))});
}

export async function runDubias(ctx,out) {
  const {mode,label,rounds,samplesPerRound}=dubiasReview;
  Object.assign(out,{execution:'browser',mode,modeLabel:label,requestedModel:ctx.spec.profile.model,
    parameters:{rounds,count:samplesPerRound,parallel:1,strict:false,stream:true,effort:'default',maxTokens:sampling.fingerprintMax}});
  const version=await readVersion(ctx.signal);
  Object.assign(out,{snapshot:version.id,detectorHash:version.detectorHash,sdk:version.sdk,
    sdkHash:version.sdkHash,builtAt:version.builtAt,dataVersion:version.dataVersion,modelCount:version.models.length});
  ctx.signal.throwIfAborted();
  const worker=new Worker('/fingerprint.js',{type:'module',credentials:'omit'});
  try {
    const call=data=>workerCall(worker,{...data,sdkHash:version.sdkHash},ctx.signal);
    // Pin and verify the snapshot before sending the first paid model request.
    await call({op:'load',version:{id:version.id,detectorHash:version.detectorHash}});
    await verifyFingerpoint(out,round=>collectRound(round,ctx,call),ctx.providerProgress);
  } finally {worker.terminate();}
}

export async function verifyFingerpoint(out,collect,progress) {
  const {rounds}=out.parameters;
  out.rounds=[];
  for (let i=1;i<=rounds;i++) {
    const round={round:i,samples:[]};
    out.rounds.push(round);
    await collect(round);
    progress(Math.round(100*i/rounds));
    if (round.error) {out.error=round.error; break;}
  }
  const last=out.rounds[rounds-1]?.analysis;
  Object.assign(out,compareCandidate(last,out.requestedModel));
  if (out.rounds.length<rounds || out.rounds.some(r=>r.analysis.decision!=='scored'))
    out.state=out.rounds.every(r=>r.samples.every(s=>s.error))?'failed':'partial';
}
