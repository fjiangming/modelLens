import {checks,fingerprintMethods,sources} from '../catalog.mjs';

export const $=id=>document.getElementById(id);
export const h=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icons=()=>window.lucide?.createIcons();
export const message=value=>{$('notice').textContent=value;};

const checkIcons={
  reasoning:'brain-circuit', cache:'layers-3', rewrite:'scan-text',
  performance:'timer', fingerprint:'fingerprint', modeltrace:'scan-search',
  bazaar:'radar', cctest:'shield-check', testllm:'flask-conical'
};

const themeKey='modellens.theme.v1';
export function initTheme() {
  const button=$('theme-toggle');
  const read=()=>{try {return localStorage.getItem(themeKey);} catch {return null;}};
  const systemDark=()=>window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const apply=theme=>{
    const dark=theme==='dark';
    document.documentElement.dataset.theme=dark?'dark':'light';
    if (button) {
      button.setAttribute('aria-pressed',String(dark));
      button.innerHTML='<i data-lucide="'+(dark?'sun':'moon')+'" aria-hidden="true"></i>';
      icons();
    }
  };
  const stored=read();
  apply(stored==='dark' || stored==='light'?stored:(systemDark()?'dark':'light'));
  if (button) {
    button.onclick=()=>{
      const next=document.documentElement.dataset.theme==='dark'?'light':'dark';
      try {localStorage.setItem(themeKey,next);} catch {}
      apply(next);
    };
  }
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change',e=>{
    if (!read()) apply(e.matches?'dark':'light');
  });
}

export function resetSecrets(root=document) {
  for (const btn of root.querySelectorAll('[data-secret-for]')) {
    const input=$(btn.dataset.secretFor);
    if (input && input.type!=='password') {
      input.type='password';
      btn.innerHTML='<i data-lucide="eye" aria-hidden="true"></i>';
    }
  }
  icons();
}

export function bindSecretToggles(root=document) {
  root.addEventListener('click',e=>{
    const btn=e.target.closest('[data-secret-for]');
    if (!btn) return;
    const input=$(btn.dataset.secretFor);
    if (!input || input.disabled) return;
    const reveal=input.type==='password';
    input.type=reveal?'text':'password';
    btn.innerHTML='<i data-lucide="'+(reveal?'eye-off':'eye')+'" aria-hidden="true"></i>';
    icons();
  });
}

export function checkbox(group,id,title,selected=false,desc='',disabled=false,glyph='') {
  const hintId=h(group+'-'+id+'-hint');
  const hint=desc?'<small id="'+hintId+'">'+h(desc)+'</small>':'';
  const accessible=desc?' aria-label="'+h(title)+'" aria-describedby="'+hintId+'"':'';
  if (glyph) {
    return '<label class="field-option check-tile"><input type="checkbox" data-group="'+h(group)+'" value="'+h(id)+'"'+
      (selected?' checked':'')+(disabled?' disabled':'')+accessible+'><span class="tile-content"><span class="tile-head">'+
      '<i data-lucide="'+h(glyph)+'" aria-hidden="true"></i><b class="tile-title">'+h(title)+'</b></span>'+hint+'</span></label>';
  }
  return '<label class="field-option"><input type="checkbox" data-group="'+h(group)+'" value="'+h(id)+'"'+
    (selected?' checked':'')+(disabled?' disabled':'')+accessible+'><span>'+h(title)+hint+'</span></label>';
}

export function checkOptions(available,selected,descriptions={},unavailable={}) {
  const isRemote=id=>Object.hasOwn(sources,id) && sources[id].execution!=='browser';
  const builtIn=available.filter(id=>!isRemote(id) && !Object.hasOwn(fingerprintMethods,id));
  const fingerprints=Object.keys(fingerprintMethods).filter(id=>available.includes(id));
  const thirdParty=available.filter(isRemote);
  return [['内置检测项',builtIn],['模型指纹检测',fingerprints],['第三方检测项',thirdParty]]
    .filter(([,ids])=>ids.length)
    .map(([title,ids])=>{
      const options=ids.map(id=>checkbox('checks',id,checks[id],selected.includes(id),unavailable[id] || descriptions[id],!!unavailable[id],checkIcons[id] || 'sliders-horizontal')).join('');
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
