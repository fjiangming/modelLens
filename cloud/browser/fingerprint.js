import {generateChallenges,loadDetector} from 'lmfpd-sdk';
let loaded, snapshot;
export {generateChallenges};
export async function analyze(outputs, version) {
  const next=version.id+'/'+version.detectorHash;
  if (!loaded || snapshot!==next) {
    snapshot=next;
    loaded=loadDetector({source:'/data/fingerprint/'+next,cache:'unused'}).catch(error=>{
      if (snapshot===next) loaded=undefined;
      throw error;
    });
  }
  return (await loaded).analyze(outputs);
}

self.onmessage=async({data})=>{
  try {
    if (data.sdkHash!==__SDK_HASH__) throw Error('SDK 快照已更新，请刷新页面。');
    const result=data.op==='start'?generateChallenges(data.count):await analyze(data.outputs,data.version);
    self.postMessage({result});
  } catch (error) {self.postMessage({error:error.message});}
};
