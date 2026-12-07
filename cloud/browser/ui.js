import {checks,sources} from '../catalog.mjs';

export const $=id=>document.getElementById(id);
export const h=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icons=()=>window.lucide?.createIcons();
export const message=value=>{$('notice').textContent=value;};
export function checkbox(group,id,title,selected=false,desc='',disabled=false) {
  const hintId=h(group+'-'+id+'-hint');
  const hint=desc?'<small id="'+hintId+'">'+h(desc)+'</small>':'';
  const accessible=desc?' aria-label="'+h(title)+'" aria-describedby="'+hintId+'"':'';
  return '<label class="field-option"><input type="checkbox" data-group="'+h(group)+'" value="'+h(id)+'"'+
    (selected?' checked':'')+(disabled?' disabled':'')+accessible+'><span>'+h(title)+hint+'</span></label>';
}
export function checkOptions(available,selected,descriptions={},unavailable={}) {
  const isRemote=id=>Object.hasOwn(sources,id) && sources[id].execution!=='browser';
  const builtIn=available.filter(id=>!isRemote(id));
  const thirdParty=available.filter(isRemote);
  return [['内置检测项',builtIn],['第三方检测项',thirdParty]].filter(([,ids])=>ids.length).map(([title,ids])=>{
    const options=ids.map(id=>checkbox('checks',id,checks[id],selected.includes(id),unavailable[id] || descriptions[id],!!unavailable[id])).join('');
    return '<fieldset class="check-group"><legend>'+title+'</legend><div class="options-grid">'+options+'</div></fieldset>';
  }).join('');
}
export const checked=group=>[...document.querySelectorAll('input[data-group="'+group+'"]:checked')].map(input=>input.value);
export function download(name,content,type='application/json') {
  const href=URL.createObjectURL(new Blob([content],{type}));
  const a=document.createElement('a'); a.href=href; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(href),15000);
}
export async function loadJSON(path,options={}) {
  const res=await fetch(path,{cache:'no-store',redirect:'error',...options});
  if (!res.ok) {
    const error=await res.json().catch(()=>({}));
    throw Error(error.error || '读取失败，HTTP '+res.status);
  }
  return res.json();
}
