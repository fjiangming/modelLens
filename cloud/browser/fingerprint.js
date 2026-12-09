import {generateChallenges,loadDetector} from 'lmfpd-sdk';
let detector;

async function load(version) {
  try {
    const source='/data/fingerprint/'+version.id+'/'+version.detectorHash;
    return await loadDetector({source,cache:'unused'});
  } catch {throw Error('指纹库加载或校验失败，请刷新页面后重试。');}
}

self.onmessage=async({data})=>{
  try {
    if (data.sdkHash!==__SDK_HASH__) throw Error('SDK 快照已更新，请刷新页面。');
    let result;
    if (data.op==='load') {
      detector=await load(data.version);
      result=true;
    } else if (data.op==='start') result=generateChallenges(data.count);
    else if (data.op==='score' && (detector || data.version)) {
      detector??=await load(data.version); // Older open pages pass the snapshot with their score request.
      result=detector.analyze(data.outputs,{strict:false});
    }
    else throw Error('指纹引擎尚未就绪，请刷新页面。');
    self.postMessage({result});
  } catch (error) {self.postMessage({error:error.message});}
};
