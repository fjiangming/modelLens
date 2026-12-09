import {checks,banks,defaultEndpoints,fingerprintMethods,hostedIds,mergeDubiasChecks,validateBank,validateSettings,withoutLegacyEvalScope} from '../catalog.mjs';
import {parseBankMarkdown} from '../bank-markdown.mjs';
import {$,checkbox,checked,checkOptions,download,icons,initTheme,loadJSON,message} from './ui.js';

const adminDescriptions={
  reasoning:'访客可从已启用题库抽题判分',cache:'原样、改头、改尾多轮缓存命中对比',
  rewrite:'核对结构化固定回执差异',performance:'测量流式首文本与总响应耗时',
  ...fingerprintMethods,
  bazaar:'第三方 BazaarLink 渠道与协议探针',cctest:'第三方 Claude 渠道归因（需平台密钥）',
  testllm:'第三方 Claude / GPT 多模式检测'
};

let revision, cleanSnapshot='';
const previewDefaults=defaultEndpoints(location.origin);

function updateBankStatus() {
  const status=$('bank-status'), raw=$('bank').value.trim();
  if (!raw) {
    status.className='tag';
    status.textContent='未填写自建题库';
    return;
  }
  try {
    const parsed=validateBank(JSON.parse(raw));
    status.className='tag good';
    status.textContent=parsed.title+' · '+parsed.items.length+' 题';
  } catch (e) {
    status.className='tag bad';
    status.textContent=e instanceof SyntaxError?'JSON 语法有误':e.message;
  }
}

function currentPayload() {
  const raw=$('bank').value.trim();
  const endpoints=Object.fromEntries(hostedIds.map(id=>[id,$('endpoint-'+id)?.value.trim() || '']));
  return {checks:checked('checks'),banks:checked('banks'),raw,published:$('published').checked,endpoints};
}

function syncDirty() {
  const dirty=cleanSnapshot!=='' && JSON.stringify(currentPayload())!==cleanSnapshot;
  $('dirty-state').hidden=!dirty;
}

function markClean() {
  cleanSnapshot=JSON.stringify(currentPayload());
  $('dirty-state').hidden=true;
}

function display(config) {
  $('checks').innerHTML=checkOptions(Object.keys(checks),mergeDubiasChecks(config.checks),adminDescriptions);
  $('banks').innerHTML=Object.entries(banks).map(([id,bank])=>checkbox('banks',id,bank.title,config.banks.includes(id),bank.purpose)).join('');
  $('bank').value=config.custom?JSON.stringify(config.custom,null,2):'';
  $('published').checked=config.published;
  for (const id of hostedIds) {
    const el=$('endpoint-'+id);
    if (el) el.value=config.endpoints?.[id] || previewDefaults[id] || '';
  }
  updateBankStatus();
  icons();
}

function settings() {
  const {checks:selectedChecks,banks:selectedBanks,raw,published,endpoints}=currentPayload();
  return validateSettings({revision,checks:selectedChecks,banks:selectedBanks,custom:raw?JSON.parse(raw):null,published,endpoints},previewDefaults);
}

async function reload() {
  try {
    const config=await loadJSON('/admin/api/settings');
    display(config); revision=config.revision; $('fields').disabled=false;
    $('revision-label').textContent='当前线上版本 v'+revision;
    markClean();
    message('已载入配置，版本 '+revision+'。');
  } catch (e) { message(e.message); }
}

$('settings').onsubmit=async e=>{
  e.preventDefault();
  try {
    const body=JSON.stringify(settings());
    if (new Blob([body]).size>65536) throw Error('配置上限为 64 KiB。');
    $('fields').disabled=true;
    const config=await loadJSON('/admin/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body});
    revision=config.revision; display(config);
    $('revision-label').textContent='当前线上版本 v'+revision;
    markClean();
    message('已保存，当前版本 '+revision+'。');
  } catch (e) {message(e.message);} finally {$('fields').disabled=false;}
};

$('settings').addEventListener('input',()=>{updateBankStatus(); syncDirty();});
$('settings').addEventListener('change',()=>{updateBankStatus(); syncDirty();});
$('reload').onclick=reload;
$('backup').onclick=()=>{try {download('modellens-settings.json',JSON.stringify(settings(),null,2));} catch(e){message(e.message);}};
$('restore').onclick=()=>$('backup-file').click();
$('export-bank').onclick=()=>{
  try {download('questions.json',JSON.stringify(validateBank(JSON.parse($('bank').value)),null,2));} catch(e){message(e.message);}
};
$('load-bank').onclick=()=>$('bank-file').click();
$('clear-bank').onclick=()=>{
  if (!$('bank').value.trim()) return;
  $('bank').value=''; $('published').checked=false;
  updateBankStatus(); syncDirty();
  message('已清空自建题库草稿，保存配置后生效。');
};

for (const id of ['backup-file','bank-file']) $(id).onchange=async()=>{
  const file=$(id).files[0]; $(id).value=''; if (!file) return;
  try {
    if (file.size>256*1024) throw Error('文件过大。');
    const text=(await file.text()).replace(/^\uFEFF/,'');
    if (id==='backup-file') display(validateSettings(withoutLegacyEvalScope(JSON.parse(text)),previewDefaults));
    else {
      const bank=file.name.toLowerCase().endsWith('.md')?parseBankMarkdown(text):validateBank(JSON.parse(text));
      $('bank').value=JSON.stringify(bank,null,2); $('published').checked=false;
      updateBankStatus();
    }
    syncDirty();
    message('已载入本页，保存配置后生效。');
  } catch(e) {message(e.message);}
};

initTheme();
icons();
reload();
