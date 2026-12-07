import snapshot from '../data/model-prices.json' with {type:'json'};

const direct=new Map(), openrouter=new Map();
const normalize=id=>id.trim().toLowerCase().replace(/(claude-[a-z0-9-]*\d)\.(?=\d)/,'$1-');
export const priceDate=snapshot.date;

for (const [provider,models] of Object.entries(snapshot.rates)) {
  const index=provider==='openrouter'?openrouter:direct;
  for (const [id,[input,output]] of Object.entries(models)) {
    const quote={id,provider,input,output};
    const names=provider==='openrouter'?[id,id.split('/').at(-1)]:[provider+'/'+id,id];
    for (const alias of new Set(names.map(normalize))) {
      // An ambiguous short name needs a provider prefix to match a specific rate.
      index.set(alias,index.has(alias)?null:quote);
    }
  }
}

export function modelPrice(model,protocol,base='') {
  const name=normalize(model || '').replace(/^models\//,'');
  const id=name.replace(/^openrouter\//,'');
  let host='';
  try {host=new URL(base).hostname;} catch {}
  const routerFirst=host==='openrouter.ai' || name.startsWith('openrouter/');
  const quote=routerFirst?(openrouter.get(id) || direct.get(id)):(direct.get(id) || openrouter.get(id));
  if (quote) return {...quote,basis:'matched'};
  const reference=protocol==='messages'?'anthropic/claude-sonnet-4-6':'openai/gpt-4.1';
  return {...direct.get(reference),basis:name?'unknown':'empty'};
}
