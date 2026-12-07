import {validateBank} from './catalog.mjs';

export function parseBankMarkdown(text) {
  const blocks=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split(/^##[ \t]+\[([\w-]+)\][ \t]*$/m);
  const title=/^#[ \t]+(.+)$/m.exec(blocks[0])?.[1];
  const items=[];
  for (let i=1;i<blocks.length;i+=2) {
    const lines=blocks[i+1].split('\n');
    const footer=/^(?:参考答案|答案|Answer)[ \t]*[:：][ \t]*(.+)$/i;
    const end=lines.findLastIndex(line=>footer.test(line));
    if (end<0) throw Error(blocks[i]+' 缺少参考答案。');
    items.push({id:blocks[i],text:lines.slice(0,end).join('\n'),answer:footer.exec(lines[end])[1]});
  }
  return validateBank({title,items});
}
