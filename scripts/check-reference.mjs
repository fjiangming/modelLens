// Exercise upstream code in a worker-like JS context with no filesystem or network API.
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {banks} from '../cloud/catalog.mjs';
import {parseBenchmark} from '../cloud/benchmark.mjs';

const root=process.argv[2];
for (const [id, bank] of Object.entries(banks)) {
  if (bank.format !== 'markdown') {
    parseBenchmark(id, bank.format, await readFile(join(root, bank.file), 'utf8'));
  }
}
const dir=join(root,'resources/assets/modeltrace');
const context=vm.createContext({
  bankJSON:await readFile(join(dir,'unified_bank.json'),'utf8'),
  controlsJSON:await readFile(new URL('../tests/modeltrace-controls.json',import.meta.url),'utf8')
},{codeGeneration:{strings:false,wasm:false}});
// Keep all objects (including test random values and decoded bank arrays) inside the context.
vm.runInContext(`
  let seed=42;
  function next(){return seed=(Math.imul(1664525,seed)+1013904223)>>>0;}
  globalThis.crypto={getRandomValues:a=>a.fill(next()),randomUUID:()=>String(next())};
  globalThis.atob=s=>{
    let bits=0,buffer=0,result='';
    for (const c of s) {
      const v='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(c);
      if (v<0) continue;
      buffer=(buffer<<6)|v; bits+=6;
      if (bits>=8) {bits-=8;result+=String.fromCharCode((buffer>>bits)&255);}
    }
    return result;
  };
`,context);
const modules=new Map();
for (const name of ['challenge-browser.js','fingerprint-core.js']) {
  const mod=new vm.SourceTextModule(await readFile(join(dir,name),'utf8'),{context,identifier:name});
  await mod.link(()=>{throw Error('Unexpected ModelTrace dependency');});
  modules.set(name,mod);
}
const test=new vm.SourceTextModule(`
  import {generateChallenges} from 'challenge-browser.js';
  import {parseNumbers,analyzeGlobalOutputs} from 'fingerprint-core.js';
  const bank=JSON.parse(bankJSON), controls=JSON.parse(controlsJSON);
  const results=controls.map(c=>{
    const a=analyzeGlobalOutputs(c.outputs,bank);
    return a.decision==='accept' && a.accepted_model===c.expected;
  });
  const unknown=Array.from({length:3},()=>({expected_count:320,text:Array.from({length:320},()=>1+next()%355).join(', ')}));
  export const passed=results.every(Boolean) && analyzeGlobalOutputs(unknown,bank).decision==='reject'
    && generateChallenges(6).length===6 && parseNumbers('No answer.').length===0;
`,{context});
await test.link(name=>modules.get(name));
await test.evaluate({timeout:45000});
assert.equal(test.namespace.passed,true,'ModelTrace compatibility or attribution regression');
