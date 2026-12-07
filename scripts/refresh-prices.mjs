import {readFile,writeFile} from 'node:fs/promises';

const url='https://models.dev/api.json';
const providers=['openai','anthropic','google','deepseek','alibaba','zai','moonshotai','minimax','xai','mistral','openrouter'];
const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(60000)});
if (!response.ok) throw Error('Model price catalog returned HTTP '+response.status);
const chunks=[]; let size=0;
for await (const chunk of response.body) {
  size+=chunk.length;
  if (size>32_000_000) throw Error('Price catalog too large');
  chunks.push(chunk);
}
const catalog=JSON.parse(Buffer.concat(chunks,size));
const rates={};
const usable=rate=>Number.isFinite(rate) && rate>=0;
for (const provider of providers) {
  const models=Object.values(catalog[provider]?.models ?? {});
  const rows=models.filter(model=>model.modalities?.input?.includes('text') &&
    model.modalities?.output?.includes('text') && !/embedding|rerank/i.test(model.id) &&
    usable(model.cost?.input) && usable(model.cost?.output));
  if (!rows.length) throw Error('No text prices found for '+provider);
  rows.sort((a,b)=>a.id.localeCompare(b.id,'en'));
  rates[provider]=Object.fromEntries(rows.map(model=>[model.id,[model.cost.input,model.cost.output]]));
}
if (!rates.openai['gpt-4.1'] || !rates.anthropic['claude-sonnet-4-6']) throw Error('Reference models are missing.');
const snapshot={source:url,date:new Date().toISOString().slice(0,10),currency:'USD',perTokens:1000000,rates};
const [previous,target]=process.argv.slice(2);
if (!previous || !target) throw Error('Use npm run resources:refresh to update the verified price snapshot.');
const prior=await readFile(previous,'utf8');
await writeFile(target,JSON.stringify(JSON.parse(prior).rates)===JSON.stringify(rates)?prior:JSON.stringify(snapshot,null,2)+'\n');
console.log('Updated '+Object.values(rates).reduce((count,rows)=>count+Object.keys(rows).length,0)+' model prices.');
