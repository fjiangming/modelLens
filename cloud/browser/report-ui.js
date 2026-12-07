'use strict';
window.LensUI=(()=>{
  const h=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const icon=name=>'<i data-lucide="'+h(name)+'" aria-hidden="true"></i>';
  return {h,icon,formatPrompt:text=>'<pre class="raw-code">'+h(text)+'</pre>'};
})();
