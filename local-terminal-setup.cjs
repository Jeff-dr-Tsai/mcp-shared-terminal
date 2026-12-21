'use strict';
const readline=require('node:readline/promises');
const {runLocalProfileSetup}=require('./local-profile-setup.cjs');
const {createTerminalTheme}=require('./terminal-theme.cjs');

// The owning local process supplies its interactive terminal streams. This
// adapter alone does not prove their origin or authorize remote input.
async function requestLocalTerminalSetup({input=process.stdin,output=process.stdout,setup=runLocalProfileSetup,...context}={}){
  if(!input?.isTTY||!output?.isTTY)throw Error('請在本機互動終端中設定。');
  const theme=createTerminalTheme({stream:output});
  const rl=readline.createInterface({input,output,terminal:true});
  try{
    return await setup({...context,ask:(prompt,signal)=>rl.question(theme.paint(prompt,'prompt'),{signal}),
      show:(text,role)=>output.write(theme.message(text,role)+'\n')});
  }finally{rl.close();}
}
module.exports={requestLocalTerminalSetup};
