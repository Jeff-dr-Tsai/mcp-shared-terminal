'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {loadAgentProfiles}=require('../agent-tui-profile.cjs');
const {startTemplateProfile}=require('../profile-template.cjs');
const {runLocalProfileSetup}=require('../local-profile-setup.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {createProtectedMcp}=require('../protected-mcp.cjs');

function fixture(t,profiles){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'configured-profiles-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'profiles.json');fs.writeFileSync(file,JSON.stringify({profiles}));
  return {dir,file,profiles:loadAgentProfiles(file)};
}
const power={id:0,name:'default',type:'tui',command:process.execPath,args:[],required:{},optional:{}};
const mxc={id:1,name:'mxcshell',type:'tui',command:'mxcshell',args:['open','--workspace','${location}','--access','${access}'],required:{location:{prompt:'Workspace: '},access:{prompt:'Access: '}},optional:{}};
const agent={id:2,name:'google-antigravity-cli',type:'tui',command:'agy',args:['${session...}'],cwd:'${location}',required:{location:{prompt:'Location: '}},optional:{session:{prompt:'Session: '}}};

test('configuration defines stable numeric ids, names, types and required inputs',t=>{
  const f=fixture(t,[power,mxc,agent]);
  assert.deepEqual(f.profiles.map(p=>[p.number,p.id,p.type]),[[0,'default','tui'],[1,'mxcshell','tui'],[2,'google-antigravity-cli','tui']]);
  for(const invalid of [[power,{...agent,id:0}],[power,{...agent,name:'default'}],[{...power,type:'powershell'}],[{...mxc,type:'sandbox-tui'}],[{...agent,type:'ai-agent-tui'}],[{...agent,required:[]}]]){
    fs.writeFileSync(f.file,JSON.stringify({profiles:invalid}));assert.throws(()=>loadAgentProfiles(f.file));
  }
});

test('PowerShell uses the generic template and rejects legacy arrays',t=>{
  const f=fixture(t,[power]);
  assert.equal(f.profiles[0].type,'tui');
  fs.writeFileSync(f.file,JSON.stringify({profiles:[{...power,required:[],optional:[]}]}));
  assert.throws(()=>loadAgentProfiles(f.file));
  for(const invalid of [{...power,optional:['unexpected']},{...power,required:null}]){
    fs.writeFileSync(f.file,JSON.stringify({profiles:[invalid]}));assert.throws(()=>loadAgentProfiles(f.file));
  }
});

test('configured menu uses numeric IDs and does not invent a missing MXCShell profile',async t=>{
  const f=fixture(t,[power,agent]),messages=[],answers=['1','0'];
  const result=await runLocalProfileSetup({sessionId:'shared-ps-Ab1234',generation:randomUUID(),deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,confirmationMode:'app_tool',show:text=>messages.push(text),ask:async()=>answers.shift()});
  assert.equal(result.profileId,'default');assert.equal(result.access,'unrestricted');assert.deepEqual(result.inputs,{});
  assert.match(messages.join('\n'),/\[0\] default/);assert.match(messages.join('\n'),/\[2\] google-antigravity-cli/);
  assert.doesNotMatch(messages.join('\n'),/\[1\] MXCShell/);assert.match(messages.join('\n'),/請選擇清單/);
});

test('configured MXCShell uses its own selected executable and keeps local workspace setup',async t=>{
  const f=fixture(t,[]),deployment=path.join(f.dir,'runtime'),workspace=path.join(f.dir,'workspace');
  fs.mkdirSync(deployment);fs.mkdirSync(workspace);const executable=path.join(deployment,'mxcshell.exe');fs.writeFileSync(executable,'test');
  fs.writeFileSync(f.file,JSON.stringify({profiles:[{...mxc,command:executable}]}));const configured=loadAgentProfiles(f.file),answers=['1',workspace,'ro'];
  const result=await runLocalProfileSetup({sessionId:'shared-ps-Ab1234',generation:randomUUID(),agentProfiles:configured,show:()=>{},ask:async()=>answers.shift()});
  assert.equal(result.profileId,'mxcshell');assert.equal(result.access,'unrestricted');assert.deepEqual(result.args,['open','--workspace',workspace,'--access','ro']);
});

test('an unavailable MXCShell can be skipped without blocking PowerShell',async t=>{
  const f=fixture(t,[power,{...mxc,command:'missing-mxcshell-for-test'}]),answers=['1',f.dir,'ro','0'],messages=[];
  const result=await runLocalProfileSetup({sessionId:'shared-ps-Ab1234',generation:randomUUID(),deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,confirmationMode:'app_tool',show:text=>messages.push(text),ask:async()=>answers.shift()});
  assert.equal(result.profileId,'default');assert.match(messages.join('\n'),/找不到 CLI 程式/);
});

test('PowerShell profile stays blocked until the exact App activation is accepted',async t=>{
  const f=fixture(t,[power]);
  const terminal={writes:[],events:[],onData(){return {dispose(){}};},onExit(fn){this.events.push(fn);},write(v){this.writes.push(v);},kill(){for(const fn of this.events)fn({exitCode:1});}};
  let invocation;
  const server=createProtectedMcp({sessionFactory:createMxcshellSessionFlow,deploymentDirectory:f.dir,agentProfiles:f.profiles,profilesConfigured:true,approvalMode:'host_tool',verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,
    requestAuthorization:ctx=>runLocalProfileSetup({...ctx,confirmationMode:'app_tool',show:()=>{},ask:async()=> '0'}),
    startRuntime:selection=>startTemplateProfile(selection,f.profiles[0],{spawnPty:(...args)=>{invocation=args;return terminal;}})});
  const client=new Client({name:'powershell-profile-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return JSON.parse(r.content[0].text);};
  const pending=await call('open_terminal');assert.equal(pending.state,'AWAITING_APP_ACTIVATION');
  assert.equal(pending.activation.profileId,'default');assert.equal(pending.activation.access,'unrestricted');
  assert.equal((await call('send_line',{text:'early'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',pending.activation)).state,'READY');
  assert.equal((await call('send_line',{text:'Get-Location'})).status,'accepted');assert.deepEqual(terminal.writes,['Get-Location\r']);
  assert.equal(invocation[0],fs.realpathSync(process.execPath));assert.deepEqual(invocation[1],[]);assert.equal(invocation[2].cwd,fs.realpathSync(os.homedir()));
  await call('close_terminal');
});

test('stdio MCP starts even when the configured MXCShell is not installed',async t=>{
  const f=fixture(t,[power,{...mxc,command:'missing-mxcshell-for-test'}]);
  const env={...process.env,SHARED_TERMINAL_PROFILES:f.file,Path:f.dir,PATH:f.dir};
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'../mcp-mxcshell.cjs')],env,stderr:'pipe'});
  const client=new Client({name:'no-mxcshell-test',version:'1'});t.after(()=>client.close());
  await client.connect(transport);
  const tools=(await client.listTools()).tools.map(item=>item.name);assert.ok(tools.includes('open_terminal'));assert.ok(tools.includes('activate_terminal'));
});
