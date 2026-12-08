import {checks} from '../catalog.mjs';
import {$,h} from './ui.js';
import {modelCost} from './usage.js';
import {modelPrice,priceDate} from './pricing.js';

const tokens=new Intl.NumberFormat('zh-CN');
const usd=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'USD',maximumSignificantDigits:3});
function range(values,format=tokens) {
  if (!values) return '待估算';
  const [low,high]=values.map(n=>format.format(n));
  return low===high?low:low+' 至 '+high;
}

let current;
export function renderCost() {
  if (!current) return;
  const price=modelPrice($('model').value,$('protocol').value,$('base').value);
  const cost=modelCost(current,price.input,price.output);
  const fallback=price.basis!=='matched';
  $('usage-cost-label').textContent=fallback && current.rows.length?'参考模型扣费（USD）':'预计模型扣费（USD）';
  $('usage-cost').textContent=range(cost,usd);
  const prefix={matched:'',empty:'待选型号，暂按 ',unknown:'型号未收录，暂按 '}[price.basis];
  $('usage-basis').textContent=current.rows.length?prefix+price.id+' 公开价':'未选择检测项';
  $('usage-rates').textContent=price.id+' 每百万 token 输入 '+usd.format(price.input)+'，输出 '+usd.format(price.output)+
    '。models.dev / '+price.provider+' 价格快照，'+priceDate+'。';
}

export function renderUsage(usage) {
  current=usage;
  $('estimate').hidden=false;
  $('usage-count').textContent='已选 '+usage.rows.length+' 项';
  $('usage-credit-label').textContent=usage.credits?'预计 CCTest 平台扣额':'预计第三方平台扣额';
  $('usage-credit-cost').textContent=usage.credits?'套餐折合 ¥'+usage.creditCostCny.toLocaleString('zh-CN',{maximumSignificantDigits:4}):'';
  $('usage-total').textContent=range(usage.total);
  $('usage-input').textContent=range(usage.input);
  $('usage-output').textContent=range(usage.output);
  $('usage-credits').textContent=usage.credits+' 次';
  const ioBar=$('usage-io-bar');
  if (ioBar) {
    const hasVolume=usage.input && usage.total && usage.total[1]>0;
    const inShare=hasVolume?Math.max(4,Math.min(96,Math.round((usage.input[1]/usage.total[1])*100))):0;
    ioBar.value=inShare;
    if ($('usage-io-left')) $('usage-io-left').textContent=hasVolume?'输入占比 '+inShare+'%':'输入占比 --';
    if ($('usage-io-right')) $('usage-io-right').textContent=hasVolume?'输出占比 '+(100-inShare)+'%':'输出占比 --';
  }
  const incomplete=usage.rows.filter(r=>!r.input);
  $('usage-hint').textContent=incomplete.length?incomplete.map(r=>checks[r.id]+' · '+r.note).join('　'):
    usage.rows.length?'按所选采样规模估算，实际用量随分词、回复长度和重试次数变化。':'勾选检测项后显示用量。';
  $('usage-detail').hidden=!usage.rows.length;
  $('usage-rows').innerHTML=usage.rows.map(row=>{
    const summary='<tr data-usage="'+h(row.id)+'"><th scope="row">'+h(checks[row.id])+'<small>'+h(row.note)+
      '</small></th><td>'+range(row.input)+'</td><td>'+range(row.output)+'</td></tr>';
    const parts=(row.parts || []).map(part=>'<tr class="usage-mode" data-usage-mode="'+h(part.id)+'"><th scope="row">'+h(part.note)+
      '</th><td>'+range(part.input)+'</td><td>'+range(part.output)+'</td></tr>');
    return summary+parts.join('');
  }).join('');
  renderCost();
}