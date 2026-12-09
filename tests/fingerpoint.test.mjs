import assert from 'node:assert/strict';
import test from 'node:test';
import {compareCandidate,verifyFingerpoint} from '../cloud/browser/fingerpoint.js';
import {execute,planChecks} from '../cloud/browser/diagnostics.js';
import {estimateUsage} from '../cloud/browser/usage.js';

const first={model:'gpt-6-astra',display_name:'gpt-6-astra/6.1-sol'};
const other={model:'claude-opus-5.5',display_name:'Claude Opus 5.5'};
const scored=(top,others=[])=>({decision:'scored',prediction:top.model,prediction_name:top.display_name,
  results:[top,...others],used_outputs:3});

test('Fingerpoint resolves original IDs before display names and explicit reference aliases using the full ranking',()=>{
  const rows=Array.from({length:6},(_,i)=>({model:'other-'+i}));
  const analysis=scored(first,[...rows,other]);
  const compare=model=>compareCandidate(analysis,model);
  assert.equal(compare(' GPT-6-ASTRA ').comparison.method,'exact_id');
  assert.equal(compare(first.display_name).comparison.method,'reference_name');
  assert.equal(compare('gpt-6-1-sol').comparison.method,'combined_reference');
  assert.equal(compare('gpt-6.1-sol').comparison.combined_candidate,true);
  assert.equal(compare('6.1-sol').comparison.listed,false);
  assert.equal(compare('claude-opus-5-5').comparison.listed,true);
  assert.equal(compare('claude-opus-5-5').verdictKey,'candidate_differs');
  const candidate=compareCandidate(scored(other),'claude-opus-5-5');
  assert.equal(candidate.comparison.method,'version_separator');
  assert.equal(candidate.verdictKey,'candidate_match');
  for (const model of ['claude-opus-5-5-20261201','claude-opus-5','claude-opus-5.5-thinking'])
    assert.equal(compareCandidate(scored(other),model).comparison.listed,false);
  const ambiguous=scored(first,[...rows,{model:'gpt-other',display_name:'gpt-other/6.1-sol'}]);
  assert.equal(compareCandidate(ambiguous,'gpt-6.1-sol').comparison.method,'ambiguous');
  assert.equal(compareCandidate(ambiguous,'gpt-6.1-sol').verdictKey,'scored');
  ambiguous.results.push({model:'gpt-6.1-sol'});
  assert.equal(compareCandidate(ambiguous,'gpt-6.1-sol').verdictKey,'candidate_differs');
  assert.equal(compareCandidate({decision:'scored'},first.model).comparison.method,'unavailable');
  for (const decision of ['partial','unscorable','not_model'])
    assert.equal(compareCandidate({...analysis,decision},first.model).verdictKey,decision);
});

test('only round three decides the name check, including when the first two agree or the run stops early',async()=>{
  async function outcome(analyses,broken) {
    const out={state:'running',requestedModel:other.model,parameters:{rounds:3}};
    await verifyFingerpoint(out,async round=>{
      round.analysis=analyses[round.round-1];
      round.samples.push({text:'sample'});
      if (round.round===broken) round.error='network';
    },()=>{});
    return out;
  }
  const match=scored(other,[first]), different=scored(first,[other]);
  assert.equal((await outcome([different,different,match])).verdictKey,'candidate_match');
  assert.equal((await outcome([match,match,different])).verdictKey,'candidate_differs');
  for (const decision of ['partial','unscorable','not_model']) {
    const result=await outcome([match,match,{...match,decision}]);
    assert.equal(result.verdictKey,decision);
    assert.equal(result.state,'partial');
  }
  const stopped=await outcome([match,match],2);
  assert.equal(stopped.rounds.length,2);
  assert.equal(stopped.verdictKey,'unscorable');
  assert.equal(stopped.state,'partial');
});

test('one Dubias stage estimates nine model requests independently of the general sampling rounds',()=>{
  const plan=planChecks(['fingerprint'],{},'chat',[]);
  assert.equal(plan.dubiasMode,'fingerpoint');
  assert.deepEqual(plan.stages,['fingerprint']);
  assert.throws(()=>planChecks(['fingerprint','fingerpoint'],{},'chat',[]),/停用/);
  assert.ok(!Object.hasOwn(planChecks(['modeltrace'],{},'chat',[]),'dubiasMode'));
  for (const rounds of [1,10]) {
    const usage=estimateUsage({...plan,rounds});
    assert.equal(usage.rows.length,1);
    assert.match(usage.rows[0].note,/共 9 次/);
    assert.deepEqual(usage.input,[9*120,9*420]);
    assert.deepEqual(usage.output,[9*580,9*1050]);
    assert.equal(usage.credits,0);
  }
});

test('a failed Dubias snapshot makes zero model calls and no key crosses the asset request',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'/data/fingerprint/version.json');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.mode,'same-origin');
    assert.equal(opts.headers,undefined);
    return Response.json({bad:true});
  });
  const run=await execute({results:{},spec:{stages:['fingerprint'],profile:{model:'fixture'}}},{
    key:'fixture-private',permissions:{},signal:new AbortController().signal,progress:()=>{}});
  assert.equal(run.state,'failed');
  assert.equal(run.results.fingerprint.mode,'fingerpoint');
  assert.match(run.results.fingerprint.error,/版本清单无效/);
  assert.equal(fetch.mock.callCount(),1);
});
