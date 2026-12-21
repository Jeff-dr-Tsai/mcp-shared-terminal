'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {createProtectedMcp}=require('../protected-mcp.cjs');
const {createMxcshellSessionFlow}=require('../mxcshell-session-flow.cjs');
const {normalizeTemplate,validateTemplateSelection}=require('../profile-template.cjs');

function makeProfile(id,name){return normalizeTemplate({id,name,type:'tui',command:process.execPath,args:['${session...}'],cwd:'${location}',required:{location:{prompt:'Location: '}},optional:{session:{prompt:'Session: '}}});}
function selection(ctx,profile,workspace,session=''){return {status:'local_selection',sessionId:ctx.sessionId,generation:ctx.generation,...validateTemplateSelection({profileId:profile.id,inputs:{location:workspace,session}},[profile])};}

test('multiple sessions isolate activation, input, output and closing',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shared-multi-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const workspace=path.join(dir,'workspace'),deployment=path.join(dir,'runtime');fs.mkdirSync(workspace);fs.mkdirSync(deployment);
  const profiles=[makeProfile(1,'mxcshell'),makeProfile(2,'google-antigravity-cli')],terminals=[];
  const sessionFactory=({server})=>{
    const index=terminals.length,terminal={writes:[],exit:[],data:[],onData(fn){this.data.push(fn);return {dispose(){}};},onExit(fn){this.exit.push(fn);},write(v){this.writes.push(v);},kill(){for(const fn of this.exit)fn({exitCode:1});}};
    terminals.push(terminal);
    return createMxcshellSessionFlow({server,deploymentDirectory:deployment,agentProfiles:profiles,approvalMode:'host_tool',verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,
      requestAuthorization:async ctx=>selection(ctx,profiles[index===1?1:0],workspace,index===1?'--conversation=example':''),
      startRuntime:selection=>({profileId:selection.profileId,ready:false,terminal})});
  };
  const server=createProtectedMcp({sessionFactory,multiSession:true}),client=new Client({name:'multi-session-test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return JSON.parse(r.content[0].text);};
  const first=await call('open_terminal'),second=await call('open_terminal');
  assert.notEqual(first.sessionId,second.sessionId);
  assert.equal(first.state,'AWAITING_APP_ACTIVATION');assert.equal(second.state,'AWAITING_APP_ACTIVATION');
  const listing=await call('list_terminals');assert.equal(listing.sessions.length,2);
  assert.deepEqual(listing.sessions.map(s=>s.profileId).sort(),['google-antigravity-cli','mxcshell']);
  assert.equal((await call('send_line',{text:'ambiguous'})).reason,'session_id_required');
  assert.equal((await call('send_line',{sessionId:first.sessionId,text:'early'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',{...first.activation,sessionId:second.sessionId})).reason,'activation_context_mismatch');
  assert.equal((await call('activate_terminal',first.activation)).state,'READY');
  assert.equal((await call('send_line',{sessionId:second.sessionId,text:'early'})).reason,'session_not_ready');
  assert.equal((await call('activate_terminal',second.activation)).state,'READY');
  assert.equal((await call('send_line',{sessionId:first.sessionId,text:'mxcshell'})).status,'accepted');
  assert.equal((await call('send_line',{sessionId:second.sessionId,text:'gemini'})).status,'accepted');
  assert.deepEqual(terminals[0].writes,['mxcshell\r']);assert.deepEqual(terminals[1].writes,['gemini\r']);
  await call('close_terminal',{sessionId:first.sessionId});
  assert.equal((await call('send_line',{sessionId:second.sessionId,text:'still active'})).status,'accepted');
  const third=await call('open_terminal');assert.equal(third.state,'AWAITING_APP_ACTIVATION');assert.notEqual(third.sessionId,first.sessionId);
  await call('close_terminal',{sessionId:second.sessionId});await call('close_terminal',{sessionId:third.sessionId});
});

test('cancelling one pending local setup does not cancel another',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shared-multi-pending-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const workspace=path.join(dir,'workspace'),deployment=path.join(dir,'runtime');fs.mkdirSync(workspace);fs.mkdirSync(deployment);
  const pending=[],profile=makeProfile(1,'mxcshell');
  const sessionFactory=({server})=>createMxcshellSessionFlow({server,deploymentDirectory:deployment,agentProfiles:[profile],approvalMode:'host_tool',verifyLocalOrigin:async()=>true,verifyRuntime:async()=>true,
    requestAuthorization:ctx=>new Promise(resolve=>pending.push({ctx,resolve})),
    startRuntime:()=>({profileId:'mxcshell',ready:false,terminal:{onData(){return {dispose(){}};},onExit(){},write(){},kill(){}}})});
  const server=createProtectedMcp({sessionFactory,multiSession:true}),client=new Client({name:'multi-pending-test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});return JSON.parse(r.content[0].text);};
  const first=call('open_terminal'),second=call('open_terminal');
  for(let i=0;i<100&&pending.length<2;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(pending.length,2);
  assert.equal((await call('list_terminals')).sessions.length,2);
  assert.equal((await call('close_terminal',{sessionId:pending[0].ctx.sessionId})).state,'TERMINATED');
  assert.equal((await first).state,'TERMINATED');
  const ctx=pending[1].ctx;pending[1].resolve(selection(ctx,profile,workspace));
  assert.equal((await second).state,'AWAITING_APP_ACTIVATION');
  await call('close_terminal',{sessionId:ctx.sessionId});
});
