import {generateChallenges} from './challenge-browser.js';
import {analyzeGlobalOutputs,parseNumbers} from './fingerprint-core.js';

let bank;
self.onmessage=({data})=>{
  try {
    let result;
    if (data.op==='start') {
      bank=JSON.parse(new TextDecoder().decode(data.bank));
      result={challenges:generateChallenges(6),modelCount:bank.models.length};
    } else if (data.op==='count') result=parseNumbers(data.text).length;
    else if (data.op==='score') result=analyzeGlobalOutputs(data.outputs,bank);
    else throw Error();
    self.postMessage({result});
  } catch { self.postMessage({error:'ModelTrace 指纹引擎与当前快照不兼容。'}); }
};
