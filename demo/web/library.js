'use strict';

window.LensUI = (() => {
  const h = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
  const icon = name => '<i data-lucide="' + h(name) + '" aria-hidden="true"></i>';
  const icons = () => window.lucide?.createIcons({attrs:{width:16, height:16}});
  const attr = value => h(value);
  function btn(action, label, glyph, primary=false) {
    return '<button type="button" class="ml-btn' + (primary?' ml-primary':'') + '" data-studio="' + attr(action) + '">' + (glyph?icon(glyph):'') + h(label) + '</button>';
  }
  function link(url, label, glyph, download=false) {
    return '<a class="ml-btn" href="' + attr(url) + '" ' + (download?'download':'target="_blank" rel="noopener noreferrer"') + '>' + icon(glyph) + h(label) + '</a>';
  }
  function show(title, body) {
    const dialog = document.getElementById('studio-dialog');
    dialog.innerHTML='<div class="sd-header"><h2 id="studio-dialog-title">'+h(title)+'</h2><button type="button" class="ml-icon-btn" aria-label="关闭" data-studio="close">'+icon('x')+'</button></div><div class="sd-body">'+body+'</div>';
    if(!dialog.open)dialog.showModal();
    icons();
    return dialog;
  }
  function close() { document.getElementById('studio-dialog').close(); }
  function notice(text) {
    const out=document.getElementById('studio-notice');
    clearTimeout(notice.timer); out.textContent=text; out.hidden=false;
    notice.timer=setTimeout(()=>{out.hidden=true;},3200);
  }
  function download(name, text, type='application/json') {
    const url=URL.createObjectURL(new Blob([text],{type}));
    const a=document.createElement('a'); a.href=url; a.download=name; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function formatPrompt(text) {
    const match=/^A[)）.][ \t]/m.exec(text);
    if(!match)return '<pre class="question-text">'+h(text)+'</pre>';
    const choices=text.slice(match.index).split(/^(?=[A-H][)）.][ \t])/m).filter(Boolean);
    if(choices.length<2)return '<pre class="question-text">'+h(text)+'</pre>';
    return '<pre class="question-text">'+h(text.slice(0,match.index).trimEnd())+'</pre><ol class="answer-options">'+choices.map(c=>'<li><b>'+h(c[0])+'</b><span>'+h(c.slice(2).trim())+'</span></li>').join('')+'</ol>';
  }
  async function api(path, payload) {
    const opts=payload===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)};
    const response=await fetch(path,opts);
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'服务暂时无法响应。');
    return data;
  }
  return {h,icon,icons,btn,link,show,close,notice,download,formatPrompt,api};
})();

window.BenchLibrary = (() => {
  const {h,icon,icons,btn,link,show,close,notice,formatPrompt,api}=LensUI;
  let banks=[], sample=null, active='reasoning-18', refreshView, runBank, validated=null;
  const current=()=>banks.find(b=>b.key===active)||banks[0];
  const get=key=>banks.find(b=>b.key===key);
  const action=(a,id,label,glyph)=>'<button type="button" class="ml-btn" data-studio="'+a+'" data-id="'+h(id)+'">'+icon(glyph)+h(label)+'</button>';
  const publicPath=b=>'/p/'+encodeURIComponent(b.key);
  const status=b=>!b.published?'私有草稿':b.published===b.revision?'已公开':'有未发布修改';
  const formActions=(submit,extra='')=>'<p class="form-error" role="alert"></p><div class="sd-actions">'+extra+'<button class="ml-btn ml-primary" type="submit">'+icon('check')+h(submit)+'</button></div>';
  const copyDraft=b=>({title:b.title,instructions:b.instructions,items:b.items.map(q=>({...q}))});
  function selectBank(key) {
    active=key;
    try{localStorage.setItem('modelLens.selectedLibrary',key);}catch{}
  }
  async function load() {
    const data=await api('/api/library');
    banks=data.banks; sample=data.sample;
    try{
      const previous=localStorage.getItem('modelLens.selectedLibrary');
      if(get(previous))active=previous;
    }catch{}
  }
  function update(bank,message) {
    const idx=banks.findIndex(b=>b.key===bank.key);
    if(idx<0)banks.push(bank);else banks[idx]=bank;
    selectBank(bank.key);
    close(); refreshView(); notice(message);
  }
  function render() {
    const b=current();
    const kinds=[...new Set(b.items.map(q=>q.kind))];
    const rail=banks.map(x=>'<button type="button" data-studio="choose-bank" data-id="'+h(x.key)+'" aria-pressed="'+(x.key===b.key)+'">'+icon(x.builtIn?'library-big':'book-copy')+'<span><b>'+h(x.title)+'</b><small>'+(x.builtIn?'内置':'自建')+' · '+x.items.length+' 题 · v'+x.revision+'</small></span></button>').join('');
    const rows=b.items.map(q=>'<details class="library-question" data-kind="'+h(q.kind)+'" data-id="'+h(q.id)+'"><summary><code>'+h(q.id)+'</code><span class="q-preview">'+h(q.text.split('\n')[0])+'</span><small>'+h(q.kind)+'</small>'+icon('chevron-down')+'</summary><div class="question-body">'+formatPrompt(q.text)+'<div class="q-key"><span>参考答案</span><code>'+h(q.answer)+'</code></div><div class="row-actions">'+action('edit-question',q.id,'编辑','pencil')+action('delete-question',q.id,'删除','trash-2')+'</div></div></details>').join('');
    return '<div class="workspace-title"><div><div class="kicker">'+icon('library-big')+'评测资产</div><h1>题库工作台</h1></div><div class="row-actions">'+link('/public','公开目录','globe-2')+btn('import','导入题库','upload')+btn('new-bank','新建题库','plus',true)+'</div></div>'+
      '<div class="library-layout"><aside class="library-rail" aria-label="题库列表"><h3>我的题库 <small>'+banks.length+'</small></h3>'+rail+'</aside><section class="library-content"><div class="section-top"><div><span class="flag">'+h(status(b))+'</span><h2>'+h(b.title)+'</h2><p class="muted">v'+b.revision+' · '+b.items.length+' 道题 · '+kinds.length+' 种题型</p></div><div class="row-actions">'+btn('publish-dialog','公开设置','globe-2')+btn('use-bank','以此检测','play',true)+'</div></div>'+
      '<div class="bank-tools">'+btn('edit-bank','名称与作答说明','settings-2')+link('/api/banks/'+b.key+'/markdown','导出维护文件 .md','download',true)+(b.published?link(publicPath(b),'查看公开页','external-link'):'')+'</div>'+
      '<div class="question-tools"><label class="search-box">'+icon('search')+'<input type="search" aria-label="搜索题号或题干" placeholder="搜索题号或题干" data-filter="text"></label><select aria-label="题型" data-filter="kind"><option value="">所有题型</option>'+kinds.map(t=>'<option>'+h(t)+'</option>').join('')+'</select>'+btn('add-question','添加题目','plus')+'</div>'+
      '<div class="question-list">'+rows+'</div><p class="no-questions muted"'+(rows?' hidden':'')+'>'+(rows?'没有匹配的题目。':'题库中还没有题目。')+'</p></section></div>';
  }
  function bankForm(isNew) {
    const b=current();
    show(isNew?'新建题库':'名称与作答说明','<form data-bank-form="bank" data-new="'+isNew+'"><label class="s-field">题库名称<input name="title" required value="'+h(isNew?'':b.title)+'"></label><label class="s-field">统一作答说明<textarea name="instructions" rows="6">'+h(isNew?'':b.instructions)+'</textarea></label>'+formActions(isNew?'创建草稿':'保存修改')+'</form>');
  }
  function questionForm(id) {
    const q=current().items.find(x=>x.id===id);
    show(q?'编辑 '+id:'添加题目','<form data-bank-form="question" data-old="'+h(q?.id||'')+'"><label class="s-field">固定题号<input name="qid" required value="'+h(q?.id||'')+'" placeholder="例如 q19"></label><label class="s-field">题干与选项<textarea name="text" rows="10" required>'+h(q?.text||'')+'</textarea></label><label class="s-field">参考答案<input name="answer" required value="'+h(q?.answer||'')+'"></label>'+formActions('保存题目')+'</form>');
  }
  function publishDialog() {
    const b=current();
    const published=b.published?'<div class="bank-tools">'+link(publicPath(b),'打开公开页 v'+b.published,'external-link')+link(publicPath(b)+'/download','下载公开 HTML','download',true)+'</div>':'';
    show('公开设置','<form data-bank-form="publish"><p class="dialog-lead">'+h(b.title)+' <span class="flag">v'+b.revision+'</span></p><p class="muted">'+b.items.length+' 道题 · '+h(status(b))+'</p>'+published+
      '<label class="check-line"><input type="checkbox" name="answers"'+(b.answersVisible?' checked':'')+'>公开页包含参考答案</label><p class="muted">发布生成只读版本。后续编辑会保存到草稿，下一次发布时更新公开页。</p>'+formActions('发布此版本',b.published?btn('unpublish','撤回公开','eye-off'):'')+'</form>');
  }
  const uploadField=(key,label,ext)=>'<label class="s-field">'+label+'<input type="file" data-upload="'+key+'" accept="'+ext+'"></label><label class="s-field"><span class="sr-label">'+label+'文本</span><textarea name="'+key+'" rows="5" placeholder="也可以粘贴文本"></textarea></label>';
  function importDialog(mode='txt') {
    validated=null;
    const b=current();
    const fields=mode==='txt'?'<label class="s-field">题库名称<input name="title" required placeholder="例如 综合推理题库"></label>'+uploadField('questions','题目 TXT','.txt')+uploadField('answers','参考答案 TXT','.txt'):
      uploadField('markdown','Markdown 维护文件','.md,.markdown,.txt')+'<details class="format-guide"><summary>查看单文件格式</summary><pre># 我的题库\n\n统一作答说明\n\n## [q01]\n\n题干与选项\n\n答案：B</pre></details>';
    show('导入题库','<div class="ml-seg"><button type="button" data-studio="import-txt" aria-pressed="'+(mode==='txt')+'">题目 + 答案 TXT</button><button type="button" data-studio="import-md" aria-pressed="'+(mode==='md')+'">单份 Markdown</button></div>'+
      '<form data-bank-form="import" data-mode="'+mode+'">'+fields+'<label class="s-field">导入到<select name="destination"><option value="new">新建题库</option><option value="'+h(b.key)+'">替换草稿 · '+h(b.title)+' v'+b.revision+'</option></select></label>'+
      '<div class="import-preview" aria-live="polite"></div><p class="form-error" role="alert"></p><div class="sd-actions">'+btn('preflight','预览配对结果','list-checks',true)+'<button class="ml-btn" type="submit" disabled>'+icon('check')+'确认导入</button></div></form>');
  }
  async function preview(form) {
    const fields=Object.fromEntries(new FormData(form));
    const result=await api('/api/preview',{...fields,format:form.dataset.mode});
    const target=form.querySelector('.import-preview');
    target.innerHTML='<strong>'+result.bank.items.length+' 道题 · '+(result.errors.length?result.errors.length+' 个待修正问题':'题号与答案全部配对')+'</strong>'+
      (result.errors.length?'<ul>'+result.errors.map(e=>'<li>'+h(e)+'</li>').join('')+'</ul>':'')+
      '<div class="pair-grid">'+result.bank.items.map(q=>'<span><code>'+h(q.id)+'</code> '+h(q.answer||'缺少答案')+'</span>').join('')+'</div>';
    validated=result.errors.length?null:result.bank;
    form.querySelector('[type="submit"]').disabled=!validated;
  }
  async function submit(form) {
    const b=current(), fields=Object.fromEntries(new FormData(form)), mode=form.dataset.bankForm;
    const draft=copyDraft(b);
    if(mode==='publish'){
      return update(await api('/api/banks/'+b.key+'/publish',{revision:b.revision,showAnswers:fields.answers==='on'}),'公开版本已更新。');
    }
    if(mode==='import'){
      if(!validated)return;
      const dest=get(fields.destination);
      const bank=await api(dest?'/api/banks/'+dest.key+'/save':'/api/banks',{revision:dest?.revision,draft:validated});
      return update(bank,'已导入 '+bank.items.length+' 道题。');
    }
    if(mode==='bank'){
      draft.title=fields.title.trim(); draft.instructions=fields.instructions;
      if(form.dataset.new==='true'){
        draft.items=[]; return update(await api('/api/banks',{draft}),'已创建题库草稿。');
      }
    }else if(mode==='question'){
      const index=draft.items.findIndex(q=>q.id===form.dataset.old);
      const item={id:fields.qid,text:fields.text,answer:fields.answer};
      if(index<0)draft.items.push(item); else draft.items[index]=item;
    }else if(mode==='remove'){
      draft.items=draft.items.filter(q=>q.id!==form.dataset.id);
    }
    return update(await api('/api/banks/'+b.key+'/save',{revision:b.revision,draft}),'已保存草稿 v'+(b.revision+1)+'。');
  }
  function filterRows(root) {
    const query=root.querySelector('[data-filter="text"]').value.trim().toLowerCase();
    const type=root.querySelector('[data-filter="kind"]').value;
    let count=0;
    root.querySelectorAll('.library-question').forEach(row=>{
      row.hidden=Boolean((type && row.dataset.kind!==type)||!row.textContent.toLowerCase().includes(query));
      if(!row.hidden)count++;
    });
    root.querySelector('.no-questions').hidden=count>0;
  }
  function bind(root,redraw,onRun) {
    refreshView=redraw; runBank=onRun;
    root.addEventListener('click',async event=>{
      const control=event.target.closest('[data-studio]');
      if(!control)return;
      const which=control.dataset.studio,id=control.dataset.id,b=current();
      try{
        if(which==='close')close();
        if(which==='choose-bank'){selectBank(id); refreshView();}
        if(which==='new-bank'||which==='edit-bank')bankForm(which==='new-bank');
        if(which==='add-question'||which==='edit-question')questionForm(id);
        if(which==='delete-question')show('删除题目','<form data-bank-form="remove" data-id="'+h(id)+'"><p>从草稿中删除 <b>'+h(id)+'</b>？</p>'+formActions('确认删除')+'</form>');
        if(which==='publish-dialog')publishDialog();
        if(which==='unpublish')update(await api('/api/banks/'+b.key+'/unpublish',{revision:b.revision}),'已撤回公开页。');
        if(which==='use-bank'){if(b.items.length)runBank(b.key);else notice('添加题目后即可检测。');}
        if(['import','import-txt','import-md'].includes(which))importDialog(which==='import-md'?'md':'txt');
        if(which==='preflight')await preview(control.closest('form'));
      }catch(error){const out=control.closest('form')?.querySelector('.form-error'); if(out)out.textContent=error.message;else notice(error.message);}
    });
    root.addEventListener('submit',async e=>{
      const form=e.target;
      if(!form.matches('[data-bank-form]'))return;
      e.preventDefault();
      const submitBtn=form.querySelector('[type="submit"]'); submitBtn.disabled=true;
      try{await submit(form);}catch(err){form.querySelector('.form-error').textContent=err.message;submitBtn.disabled=false;}
    });
    root.addEventListener('input',e=>{
      if(e.target.dataset.filter)filterRows(root);
      const f=e.target.closest('[data-bank-form="import"]');
      if(f && e.target.name!=='destination'){
        validated=null;f.querySelector('.import-preview').textContent='';f.querySelector('[type="submit"]').disabled=true;
      }
    });
    root.addEventListener('change',async e=>{
      if(e.target.dataset.filter)filterRows(root);
      const key=e.target.dataset.upload, file=e.target.files?.[0];
      if(!key||!file)return;
      const f=e.target.form;
      try{
        const bytes=await file.arrayBuffer(); let value;
        try{value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{value=new TextDecoder('gb18030').decode(bytes);}
        f.elements[key].value=value;
        if(key==='questions' && !f.elements.title.value)f.elements.title.value=file.name.replace(/\.[^.]+$/,'');
        f.elements[key].dispatchEvent(new Event('input',{bubbles:true}));
      }catch(error){f.querySelector('.form-error').textContent=error.message;}
    });
  }
  return {load,bind,render,get,current,all:()=>banks,sample:()=>sample};
})();
