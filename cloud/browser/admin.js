import {checks,banks,defaultEndpoints,hostedIds,validateBank,validateSettings,withoutLegacyEvalScope} from '../catalog.mjs';
import {parseBankMarkdown} from '../bank-markdown.mjs';
import {$,checkbox,checked,checkOptions,download,icons,loadJSON,message} from './ui.js';

let revision;
const previewDefaults=defaultEndpoints(location.origin);
function display(config) {
  $('checks').innerHTML=checkOptions(Object.keys(checks),config.checks);
  $('banks').innerHTML=Object.entries(banks).map(([id,bank])=>checkbox('banks',id,bank.title,config.banks.includes(id),bank.purpose)).join('');
  $('bank').value=config.custom?JSON.stringify(config.custom,null,2):'';
  $('published').checked=config.published;
  for (const id of hostedIds) $('endpoint-'+id).value=config.endpoints?.[id] || previewDefaults[id] || '';
}
function settings() {
  const raw=$('bank').value.trim();
  const endpoints=Object.fromEntries(hostedIds.map(id=>[id,$('endpoint-'+id).value.trim()]));
  return validateSettings({revision,checks:checked('checks'),banks:checked('banks'),custom:raw?JSON.parse(raw):null,published:$('published').checked,endpoints},previewDefaults);
}
async function reload() {
  try {
    const config=await loadJSON('/admin/api/settings');
    display(config); revision=config.revision; $('fields').disabled=false;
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
    revision=config.revision; display(config); message('已保存，当前版本 '+revision+'。');
  } catch (e) {message(e.message);} finally {$('fields').disabled=false;}
};
$('reload').onclick=reload;
$('backup').onclick=()=>{try {download('modellens-settings.json',JSON.stringify(settings(),null,2));} catch(e){message(e.message);}};
$('restore').onclick=()=>$('backup-file').click();
$('export-bank').onclick=()=>{
  try {download('questions.json',JSON.stringify(validateBank(JSON.parse($('bank').value)),null,2));} catch(e){message(e.message);}
};
$('load-bank').onclick=()=>$('bank-file').click();
for (const id of ['backup-file','bank-file']) $(id).onchange=async()=>{
  const file=$(id).files[0]; $(id).value=''; if (!file) return;
  try {
    if (file.size>256*1024) throw Error('文件过大。');
    const text=(await file.text()).replace(/^\uFEFF/,'');
    if (id==='backup-file') display(validateSettings(withoutLegacyEvalScope(JSON.parse(text)),previewDefaults));
    else {
      const bank=file.name.toLowerCase().endsWith('.md')?parseBankMarkdown(text):validateBank(JSON.parse(text));
      $('bank').value=JSON.stringify(bank,null,2); $('published').checked=false;
    }
    message('已载入本页，保存配置后生效。');
  } catch(e) {message(e.message);}
};
icons(); reload();
