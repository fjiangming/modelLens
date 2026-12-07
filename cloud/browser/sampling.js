export const sampling = {
  maxTokens:1024, blocks:768, cacheGroups:['same','head','tail'], cacheMax:32,
  rewriteMax:128, latencyMax:32, fingerprintSamples:3, fingerprintMax:4096
};
export const cacheLengths=[sampling.blocks,1536];

export async function cachePrefix(seed,group,round,blocks) {
  if (!cacheLengths.includes(blocks) || !Number.isInteger(seed) || seed<0 || seed>0xffffffff)
    throw Error('缓存前缀设置无效。');
  const encoder=new TextEncoder();
  const stem='modellens-cache-v1/'+seed+'/'+blocks+'/'+group+'/'+round+'/';
  // Each digest supplies eight fixed-width blocks; the same inputs reproduce the exact prompt.
  const batches=await Promise.all(Array.from({length:blocks/8},async(_,index)=>{
    const digest=await crypto.subtle.digest('SHA-256',encoder.encode(stem+index));
    const view=new DataView(digest);
    return Array.from({length:8},(_,word)=>view.getUint32(word*4).toString(16).padStart(8,'0')).join(' ');
  }));
  return batches.join(' ');
}

export const questionPrompt=text=>text+'\n\n最后一行请写 FINAL: <最终答案>，数值题仅写数值。';

export function draw(banks,limit,seed) {
  const unique=new Map();
  for (const [key,bank] of banks) for (const item of bank.items) {
    const normalized=item.text.trim().replace(/\s+/g,' ').toLowerCase();
    if (!unique.has(normalized)) unique.set(normalized,{...item,bankKey:key,bankTitle:bank.title,bankRevision:bank.revision});
  }
  const pool=[...unique.values()];
  let state=seed>>>0;
  for (let i=pool.length-1;i>0;i--) {
    state=(Math.imul(1664525,state)+1013904223)>>>0;
    const j=Math.floor(state/4294967296*(i+1));
    [pool[i],pool[j]]=[pool[j],pool[i]];
  }
  return pool.slice(0,limit);
}
