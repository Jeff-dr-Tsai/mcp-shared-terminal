'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {createProtectedMcp}=require('../protected-mcp.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {runLocalProfileSetup}=require('../local-profile-setup.cjs');
const {normalizeTemplate}=require('../profile-template.cjs');
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
function setup(t){
  const base=fs.realpathSync(os.tmpdir()),dir=fs.realpathSync(fs.mkdtempSync(path.join(base,'mxc-host-activation-')));
  assert.equal(path.dirname(dir).toLowerCase(),base.toLowerCase());
  t.after(()=>{const actual=fs.realpathSync(dir);assert.equal(actual.toLowerCase(),dir.toLowerCase());assert.equal(path.dirname(actual).toLowerCase(),base.toLowerCase());fs.rmSync(actual,{recursive:true,force:true});});
  const workspace=path.join(dir,'workspace'),deployment=path.join(dir,'runtime');fs.mkdirSync(workspace);fs.mkdirSync(deployment);
  const terminal={writes:[],handlers:[],onData(){return {dispose(){}};},onExit(fn){this.handlers.push(fn);},write(s){this.writes.push(s);},kill(){for(const fn of this.handlers)fn({exitCode:1});}};
  return {workspace,deployment,terminal};
}
async function connect(t,fixture,options={}){
  const prompt=deferred(),answer=deferred(),prompts=[];let first=true;
  const profile=normalizeTemplate({id:1,name:'mxcshell',type:'tui',command:process.execPath,args:['${location}'],cwd:'${location}',required:{location:{prompt:'Location: '}},optional:{}});
  const server=createProtectedMcp({sessionFactory:createMxcshellSessionFlow,approvalMode:'host_tool',deploymentDirectory:fixture.deployment,agentProfiles:[profile],
    verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,startRuntime:()=>({profileId:'mxcshell',ready:false,terminal:fixture.terminal}),
    requestAuthorization:context=>{const rest=[fixture.workspace];return runLocalProfileSetup({...context,show:()=>{},ask:async text=>{prompts.push(text);if(first){first=false;prompt.resolve();return answer.promise;}return rest.shift();}});},...options});
  const client=new Client({name:'synthetic-host',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return {error:r.isError===true,...JSON.parse(r.content[0].text)};};
  return {call,prompt,answer,prompts};
}
test('local setup requires no AUTHORIZE; activation is bound and blocks prior input',async t=>{
  const f=setup(t),s=await connect(t,f);const opening=s.call('open_terminal');await s.prompt.promise;
  assert.equal((await s.call('send_line',{text:'early'})).error,true);s.answer.resolve('1');
  const waiting=await opening;assert.equal(waiting.state,'AWAITING_APP_ACTIVATION');
  assert.equal(waiting.approval_basis,'app_policy_unverified');assert.equal(s.prompts.some(p=>p.includes('AUTHORIZE')),false);
  assert.equal('challenge' in waiting,false);assert.equal('nonce' in waiting.activation,false);
  assert.equal((await s.call('send_line',{text:'not queued'})).error,true);
  assert.equal((await s.call('read_terminal',{view:'screen'})).error,true);
  const activation=waiting.activation;
  assert.equal((await s.call('activate_terminal',{...activation,sessionId:'shared-ps-Zz1234'})).reason,'activation_context_mismatch');
  assert.equal((await s.call('activate_terminal',{...activation,workspace:f.deployment})).reason,'activation_context_mismatch');
  assert.equal((await s.call('activate_terminal',{...activation,generation:'00000000-0000-0000-0000-000000000000'})).reason,'activation_context_mismatch');
  assert.equal((await s.call('activate_terminal',{...activation,access:'rw'})).reason,'activation_context_mismatch');
  assert.equal((await s.call('activate_terminal',{...activation,readonly:[f.deployment]})).reason,'activation_context_mismatch');
  assert.equal((await s.call('send_line',{text:'still blocked'})).error,true);
  const active=await s.call('activate_terminal',activation);assert.equal(active.state,'READY');assert.equal(active.approval_basis,'app_policy_unverified');
  assert.equal((await s.call('activate_terminal',activation)).reason,'session_not_awaiting_activation');
  assert.equal((await s.call('send_line',{text:'new command'})).status,'accepted');assert.deepEqual(f.terminal.writes,['new command\r']);
  await s.call('close_terminal');assert.equal((await s.call('send_line',{text:'later'})).error,true);
});
test('activation expires and old details cannot enable input',async t=>{
  const f=setup(t),s=await connect(t,f,{activationTimeoutMs:30});const opening=s.call('open_terminal');await s.prompt.promise;s.answer.resolve('1');
  const waiting=await opening;await new Promise(r=>setTimeout(r,60));
  assert.equal((await s.call('activate_terminal',waiting.activation)).reason,'session_not_awaiting_activation');
  assert.equal((await s.call('send_line',{text:'late'})).error,true);
  assert.notEqual((await s.call('open_terminal')).state,'AWAITING_APP_ACTIVATION');
});
