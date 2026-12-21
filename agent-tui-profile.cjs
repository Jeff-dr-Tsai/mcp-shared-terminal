'use strict';
const fs=require('node:fs');
const path=require('node:path');

function loadAgentProfiles(configPath){
  if(!configPath)return [];
  if(!path.isAbsolute(configPath))throw Error('Profile 設定檔路徑必須是絕對路徑。');
  const config=JSON.parse(fs.readFileSync(configPath,'utf8').replace(/^\uFEFF/,''));
  if(!config||!Array.isArray(config.profiles)||config.profiles.length>32)throw Error('Profile 設定檔的 profiles 格式不正確。');
  const ids=new Set(),names=new Set();
  return config.profiles.map(item=>{
    if(!item||!Number.isSafeInteger(item.id)||item.id<0||ids.has(item.id)||typeof item.name!=='string'||
       !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.name)||names.has(item.name)||
       item.type!=='tui'||typeof item.command!=='string'||/[\x00-\x1f]/.test(item.command))throw Error('Profile 的 id、name、type、command 或輸入欄位不正確；請使用 tui 模板。');
    const normalized=require('./profile-template.cjs').normalizeTemplate(item);
    ids.add(item.id);names.add(item.name);return Object.freeze(normalized);
  });
}

// Parse a Windows-style argument line without executing it through a shell.
function splitArguments(text){
  const result=[];let current='',quoted=false,started=false;
  for(let i=0;i<text.length;){
    if(!quoted&&/\s/.test(text[i])){if(started){result.push(current);current='';started=false;}i++;continue;}
    if(text[i]==='\\'){
      let count=0;while(text[i]==='\\'){count++;i++;}
      if(text[i]==='"'){
        current+='\\'.repeat(Math.floor(count/2));started=true;
        if(count%2)current+='"';else quoted=!quoted;
        i++;
      }else{current+='\\'.repeat(count);started=true;}
      continue;
    }
    if(text[i]==='"'){quoted=!quoted;started=true;i++;continue;}
    current+=text[i++];started=true;
  }
  if(quoted)throw Error('啟動指令的引號未關閉。');
  if(started)result.push(current);
  return result;
}
function resolveExecutable(command,env=process.env){
  const candidates=path.isAbsolute(command)?[command]:String(env.Path||env.PATH||'').split(path.delimiter).filter(Boolean).flatMap(dir=>
    path.extname(command)?[path.join(dir,command)]:[path.join(dir,command+'.exe'),path.join(dir,command)]);
  const executable=candidates.find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}});
  if(!executable)throw Error(`找不到 CLI 程式：${command}`);
  return fs.realpathSync(executable);
}
module.exports={loadAgentProfiles,splitArguments,resolveExecutable};
