'use strict';

// Keep the text and input values unchanged; styling is presentation only.
function createTerminalTheme({stream=process.stdout,env=process.env}={}) {
  const enabled=Boolean(stream?.isTTY) && !(env.NO_COLOR!==undefined && env.NO_COLOR!=='') && env.TERM!=='dumb';
  const colors={heading:'1;96',frame:'94',option:'1;92',prompt:'96',warning:'93',success:'92',error:'91',label:'96',value:'1;97'};
  const paint=(text,style)=>enabled&&colors[style]?`\x1b[${colors[style]}m${text}\x1b[0m`:text;
  function message(text,role){
    if(!enabled)return text;
    if(role==='menu')return text.split('\n').map(line=>{
      if(line.includes('Shared Terminal'))return paint(line,'heading');
      if(line.startsWith('│')){
        const role=/^│\s+\[\d+\]/u.test(line)?'option':line.includes('遠端輸入尚未開放')?'warning':line.includes('設定這次連線要使用的 Profile')?'heading':'frame';
        return paint('│','heading')+paint(line.slice(1),role);
      }
      if(line.startsWith('╰'))return paint(line,'heading');
      return line;
    }).join('\n');
    if(role==='intro')return text.split('\n').map((line,index)=>paint(line,index===0?'heading':index===1?'label':'warning')).join('\n');
    if(role==='summary')return text.split('\n').map((line,index)=>{
      if(index===0)return paint(line,'heading');
      const colon=line.indexOf(': ');
      return colon<0?line:paint(line.slice(0,colon+2),'label')+paint(line.slice(colon+2),'value');
    }).join('\n');
    return paint(text,role);
  }
  return Object.freeze({enabled,paint,message});
}
module.exports={createTerminalTheme};
