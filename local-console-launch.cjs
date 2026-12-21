'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');

// Trusted local code selects the owner. MCP arguments must never choose it.
function spawnLocalConsole({ownerPath,hiddenForTest=false,spawnProcess=spawn,sessionId}={}){
  if(typeof ownerPath!=='string'||!path.isAbsolute(ownerPath)||typeof spawnProcess!=='function')throw Error('Invalid local console configuration.');
  const relative=path.relative(__dirname,ownerPath);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Console owner must be inside the application directory.');
  const allow=new Set(['SYSTEMROOT','WINDIR','USERPROFILE','HOMEDRIVE','HOMEPATH','LOCALAPPDATA','APPDATA','TEMP','TMP','PATH','PATHEXT','COMSPEC','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE']);
  const env={};for(const [name,value] of Object.entries(process.env))if(allow.has(name.toUpperCase()))env[name]=value;
  const args=['-NoLogo','-NoProfile','-NonInteractive','-File',path.join(__dirname,hiddenForTest?'local-console-bootstrap.ps1':'local-console-tab-bootstrap.ps1'),'-NodePath',process.execPath,'-OwnerPath',ownerPath];
  if(hiddenForTest)args.push('-HiddenForTest');
  else{
    const terminalPath=path.join(process.env.LOCALAPPDATA||'', 'Microsoft','WindowsApps','wt.exe');
    if(!path.isAbsolute(terminalPath))throw Error('找不到 Windows Terminal 的啟動路徑。');
    if(sessionId!==undefined&&!/^shared-ps-[a-zA-Z0-9]{6}$/.test(sessionId))throw Error('Invalid terminal session.');
    args.push('-PipeName',`shared-terminal-tab-${randomBytes(16).toString('hex')}`,'-TerminalPath',terminalPath,'-TabTitle',sessionId?`Shared Terminal ${sessionId}`:'Shared Terminal');
  }
  // A hidden process creates a hidden console on Windows. Only isolated tests
  // should hide it; real profile setup must be visible to the local user.
  return spawnProcess('C:\\Program Files\\PowerShell\\7\\pwsh.exe',args,{windowsHide:hiddenForTest,stdio:['pipe','pipe','pipe'],env});
}
module.exports={spawnLocalConsole};
