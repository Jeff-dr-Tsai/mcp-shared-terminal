'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');

function loadAgentProfiles(configPath){
  if(!configPath)return [];
  if(!path.isAbsolute(configPath))throw Error('Profile 設定檔路徑必須是絕對路徑。');
  const config=JSON.parse(fs.readFileSync(configPath,'utf8').replace(/^\uFEFF/,''));
  if(!config||!Array.isArray(config.profiles)||config.profiles.length>32)throw Error('Profile 設定檔的 profiles 格式不正確。');
  const ids=new Set(),names=new Set();
  return config.profiles.map(item=>{
    if(!item||!Number.isSafeInteger(item.id)||item.id<0||ids.has(item.id)||typeof item.name!=='string'||
       !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.name)||names.has(item.name)||
       !['powershell','sandbox-tui','ai-agent-tui','tui'].includes(item.type)||(item.name==='mxcshell'&&!['sandbox-tui','tui'].includes(item.type))||typeof item.command!=='string'||/[\x00-\x1f]/.test(item.command))throw Error('Profile 的 id、name、type、command 或輸入欄位不正確。');
    if(item.type==='tui'){
      const normalized=require('./profile-template.cjs').normalizeTemplate(item);
      ids.add(item.id);names.add(item.name);return Object.freeze(normalized);
    }
    if(item.type==='ai-agent-tui'){
      if(!item.command.trim()||!Array.isArray(item.required)||!Array.isArray(item.optional)||item.required.length!==1||item.required[0]!=='location'||item.optional.length!==1||item.optional[0]!=='session')
        throw Error('ai-agent-tui 需要 command、location 和選填 session。');
    }else if(![item.required,item.optional].every(value=>Array.isArray(value)?value.length===0:
      value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===0)||
      (item.type==='sandbox-tui'&&(item.name!=='mxcshell'||!item.command.trim()))){
      throw Error('powershell 與目前支援的 mxcshell sandbox-tui 不接受額外設定欄位。');
    }
    ids.add(item.id);names.add(item.name);
    return Object.freeze({id:item.name,number:item.id,type:item.type,command:item.command.trim()});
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
function argumentsFor(profile,session){
  if(typeof session!=='string'||session.length>8192||/[\x00-\x1f\x7f]/.test(session))throw Error('啟動指令格式不正確。');
  const parts=splitArguments(session.trim());
  if(!parts.length)return [];
  const name=value=>path.win32.basename(value).toLowerCase().replace(/\.exe$/,'');
  if(name(parts[0])!==name(profile.command))throw Error(`啟動指令必須以 ${profile.command} 開頭。`);
  return parts.slice(1);
}
function workspaceDirectory(value){
  if(typeof value!=='string'||!path.isAbsolute(value))throw Error('請輸入已存在的絕對目錄路徑。');
  const resolved=fs.realpathSync(value);
  if(!fs.statSync(resolved).isDirectory())throw Error('工作目錄必須是資料夾。');
  return resolved;
}
function resolveExecutable(command,env=process.env){
  const candidates=path.isAbsolute(command)?[command]:String(env.Path||env.PATH||'').split(path.delimiter).filter(Boolean).flatMap(dir=>
    path.extname(command)?[path.join(dir,command)]:[path.join(dir,command+'.exe'),path.join(dir,command)]);
  const executable=candidates.find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}});
  if(!executable)throw Error(`找不到 CLI 程式：${command}`);
  return fs.realpathSync(executable);
}
function validateAgentSelection(value,profiles){
  const profile=profiles.find(item=>item.id===value?.profileId);
  if(!profile||!['ai-agent-tui','powershell'].includes(profile.type))throw Error('找不到所選的 Profile。');
  const workspace=workspaceDirectory(value.workspace);
  const args=profile.type==='powershell'?[]:argumentsFor(profile,value.session);
  if(profile.type==='powershell'&&(value.session!==''||workspace.toLowerCase()!==workspaceDirectory(os.homedir()).toLowerCase()))throw Error('PowerShell 啟動設定不正確。');
  return {workspace,session:value.session,profileId:profile.id,access:'unrestricted',readonly:[],args};
}
async function setupPowerShellProfile({ask,show,sessionId,generation,signal,confirmationMode='local',profile}){
  if(signal?.aborted)return {status:'cancelled'};
  const workspace=workspaceDirectory(os.homedir());
  show(`Shared Terminal 本機設定 — 遠端輸入尚未開放\nRuntime: ${profile.id}\n起始目錄: ${workspace}\n權限: 目前 Windows 使用者`,'summary');
  if(confirmationMode==='local'&&(await ask('輸入 AUTHORIZE 確認本機授權；其他內容取消：',signal)).trim()!=='AUTHORIZE')return {status:'cancelled'};
  if(signal?.aborted)return {status:'cancelled'};
  return {status:confirmationMode==='local'?'local_confirmation':'local_selection',sessionId,generation,profileId:profile.id,workspace,session:'',access:'unrestricted',readonly:[],args:[]};
}
async function setupAgentProfile({ask,show,sessionId,generation,signal,confirmationMode='local',profile}){
  const question=async prompt=>{if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});const answer=await ask(prompt,signal);if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});return answer.trim();};
  try{
    show(`Shared Terminal 本機設定 — 遠端輸入尚未開放\nRuntime: ${profile.id}\n輸入 cancel 可取消。`,'intro');
    const workspace=await question('工作目錄絕對路徑：');
    if(!workspace||workspace.toLowerCase()==='cancel')return {status:'cancelled'};
    const session=await question(`啟動指令（留空使用 ${profile.command}）：`);
    if(session.toLowerCase()==='cancel')return {status:'cancelled'};
    const checked=validateAgentSelection({profileId:profile.id,workspace,session},[profile]);
    show(`${confirmationMode==='local'?'請確認本次設定':'本次設定，請在 ChatGPT 確認啟用'}：\nSession: ${sessionId}\nRuntime: ${profile.id}\n工作目錄: ${checked.workspace}\n啟動指令: ${session||profile.command}\n權限: 目前 Windows 使用者`,'summary');
    if(confirmationMode==='local'&&(await question('輸入 AUTHORIZE 確認本機授權；其他內容取消：'))!=='AUTHORIZE')return {status:'cancelled'};
    return {status:confirmationMode==='local'?'local_confirmation':'local_selection',sessionId,generation,...checked};
  }catch(error){if(error?.name==='AbortError'||signal?.aborted)return {status:'cancelled'};throw error;}
}
function startAgentProfile(selection,profile,{spawnPty,env=process.env,cols=80,rows=25}={}){
  const checked=validateAgentSelection(selection,[profile]);
  let executable;
  if(profile.type==='powershell'&&!profile.command){
    try{executable=resolveExecutable('pwsh',env);}catch{executable=resolveExecutable('powershell',env);}
  }else executable=resolveExecutable(profile.command,env);
  const childEnv={...env};
  for(const name of Object.keys(childEnv))if(/^SHARED_TERMINAL_(?:.*(?:KEY|TOKEN|SECRET)|NEW_ID)$/i.test(name))delete childEnv[name];
  const launch=spawnPty??((...args)=>require('node-pty').spawn(...args));
  return {profileId:profile.id,ready:false,terminal:launch(executable,checked.args,{cwd:checked.workspace,cols,rows,env:childEnv})};
}
module.exports={loadAgentProfiles,splitArguments,argumentsFor,validateAgentSelection,setupAgentProfile,setupPowerShellProfile,startAgentProfile,resolveExecutable};
