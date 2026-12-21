'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {loadAgentProfiles,argumentsFor,startAgentProfile}=require('../agent-tui-profile.cjs');
const {runLocalProfileSetup}=require('../local-profile-setup.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {createProtectedMcp}=require('../protected-mcp.cjs');

const profile={id:'google-antigravity-cli',type:'ai-agent-tui',command:'agy'};
function fixture(t,{cleanup=true}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-profile-'));
  if(cleanup)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const workspace=path.join(dir,'my project');fs.mkdirSync(workspace);
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'agy.exe'),'fixture');
  return {dir,workspace,bin};
}
test('loads configurable TUI profiles and rejects malformed or duplicate definitions',t=>{
  const {dir}=fixture(t),file=path.join(dir,'profiles.json');
  const item={id:2,name:profile.id,type:profile.type,command:profile.command,required:['location'],optional:['session']};
  fs.writeFileSync(file,JSON.stringify({profiles:[item]}));
  assert.deepEqual(loadAgentProfiles(file),[{...profile,number:2}]);
  fs.writeFileSync(file,JSON.stringify({profiles:[item,item]}));assert.throws(()=>loadAgentProfiles(file));
  fs.writeFileSync(file,JSON.stringify({profiles:[{...item,name:'mxcshell'}]}));assert.throws(()=>loadAgentProfiles(file));
  assert.deepEqual(loadAgentProfiles(undefined),[]);
});
test('blank and resume commands start the configured executable in the chosen directory',t=>{
  const f=fixture(t),calls=[];
  const spawnPty=(...args)=>{calls.push(args);return {};};
  const env={Path:f.bin,SHARED_TERMINAL_API_KEY:'not-for-child'};
  for(const session of ['', 'agy --conversation=4c6207ad-84dd-44d7-a573-9c7c7be698c5 --label "one two"']){
    const started=startAgentProfile({profileId:profile.id,workspace:f.workspace,session},profile,{spawnPty,env});
    assert.equal(started.profileId,profile.id);
  }
  assert.deepEqual(calls[0][1],[]);
  assert.deepEqual(calls[1][1],['--conversation=4c6207ad-84dd-44d7-a573-9c7c7be698c5','--label','one two']);
  assert.equal(calls[1][2].cwd,fs.realpathSync(f.workspace));
  assert.equal(calls[1][2].env.SHARED_TERMINAL_API_KEY,undefined);
  assert.throws(()=>argumentsFor(profile,'other --conversation=x'));
  assert.throws(()=>argumentsFor(profile,'agy "unterminated'));
});
test('agent profile communicates with a real Windows PTY process', {skip:process.platform!=='win32',timeout:20000},async t=>{
  const f=fixture(t,{cleanup:false}),localProfile={id:'test-agent',type:'ai-agent-tui',command:process.execPath};
  const script=path.join(__dirname,'fixtures','agent-tui-test.cjs');
  const started=startAgentProfile({profileId:localProfile.id,workspace:f.workspace,session:`"${process.execPath}" "${script}"`},localProfile);
  const terminal=started.terminal;
  const exited=new Promise(resolve=>terminal.onExit(resolve));
  t.after(async()=>{try{terminal.write('EXIT\r');}catch{}await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,3000))]);fs.rmSync(f.dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  let output='';let resolveReady,resolveEcho;
  const ready=new Promise(resolve=>{resolveReady=resolve;}),echo=new Promise(resolve=>{resolveEcho=resolve;});
  terminal.onData(text=>{output+=text;if(output.includes('FAKE_AGENT_STARTED'))resolveReady();if(output.includes('RECEIVED:hello'))resolveEcho();});
  await ready;terminal.write('hello\r');await echo;
});
test('agent profile requires app activation before input and binds the profile and session',async t=>{
  const f=fixture(t);let promptResolve,answerResolve;
  const prompted=new Promise(resolve=>{promptResolve=resolve;});
  const firstAnswer=new Promise(resolve=>{answerResolve=resolve;});
  const terminal={writes:[],handlers:[],onData(){return {dispose(){}};},onExit(fn){this.handlers.push(fn);},write(v){this.writes.push(v);},kill(){for(const fn of this.handlers)fn({exitCode:1});}};
  const server=createProtectedMcp({sessionFactory:createMxcshellSessionFlow,approvalMode:'host_tool',deploymentDirectory:f.bin,agentProfiles:[profile],
    verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,startRuntime:selection=>({profileId:selection.profileId,ready:false,terminal}),
    requestAuthorization:context=>{let first=true;const answers=[f.workspace,'agy --conversation=resume-id'];return runLocalProfileSetup({...context,confirmationMode:'app_tool',show:()=>{},ask:async()=>{if(first){first=false;promptResolve();return firstAnswer;}return answers.shift();}});}});
  const client=new Client({name:'agent-profile-test',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return {error:r.isError===true,...JSON.parse(r.content[0].text)};};
  const opening=call('open_terminal');await prompted;
  assert.equal((await call('send_line',{text:'setup'})).reason,'session_not_ready');
  answerResolve('2');const pending=await opening;
  assert.equal(pending.state,'AWAITING_APP_ACTIVATION');assert.equal(pending.runtime_verification,'process_started_only');
  assert.equal(pending.activation.profileId,profile.id);assert.equal(pending.activation.access,'unrestricted');
  assert.equal(pending.activation.session,'agy --conversation=resume-id');
  assert.equal((await call('read_terminal',{view:'screen'})).reason,'session_not_ready');
  assert.equal((await call('send_line',{text:'too soon'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',{...pending.activation,session:'agy --conversation=other'})).reason,'activation_context_mismatch');
  assert.equal((await call('activate_terminal',pending.activation)).state,'READY');
  assert.equal((await call('send_line',{text:'hello'})).status,'accepted');assert.deepEqual(terminal.writes,['hello\r']);
  await call('close_terminal');assert.equal((await call('send_line',{text:'late'})).status,'rejected');
});
