'use strict';

// Re-render only a bounded, plain-text terminal row; never send input to PTY.
function formatLocalStatus(text,cursorLine){
  const prefix='\r\n'+text+'\r\n';
  if(!cursorLine||typeof cursorLine.text!=='string'||cursorLine.text.length>4096||/[\x00-\x1f\x7f-\x9f]/u.test(cursorLine.text)||
     !Number.isInteger(cursorLine.columns)||cursorLine.columns<1||cursorLine.columns>500||
     !Number.isInteger(cursorLine.cursor)||cursorLine.cursor<0||cursorLine.cursor>=cursorLine.columns)return prefix;
  return prefix+cursorLine.text+'\r'+(cursorLine.cursor?`\x1b[${cursorLine.cursor}C`:'');
}
module.exports={formatLocalStatus};
