import stripAnsi from 'strip-ansi';
export const stripVTControlCharacters=stripAnsi;
export const join=(...parts)=>parts.join('/');
export async function readFile(path) {
  const match=/^\/data\/fingerprint\/([a-f0-9]{64})\/([a-f0-9]{64})\/(shared_detector\.bin|unified_bank\.json)$/.exec(path);
  if (!match) throw Error('未知指纹资产');
  const res=await fetch('/data/fingerprint/'+match[3],{credentials:'omit',redirect:'error'});
  if (!res.ok) throw Error('指纹资产加载失败');
  const data=await res.arrayBuffer();
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
  if (digest!==(match[3]==='shared_detector.bin'?match[2]:match[1])) throw Error('指纹快照已更新，请重新载入后检测。');
  return new Uint8Array(data);
}
function unavailable() { throw Error('浏览器使用站点发布的只读指纹快照'); }
export {unavailable as randomBytes,unavailable as mkdir,unavailable as rename,unavailable as rm,unavailable as stat,
  unavailable as utimes,unavailable as writeFile,unavailable as dirname,unavailable as homedir};
