'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const { Client }=require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport }=require('@modelcontextprotocol/sdk/inMemory.js');
const {createProtectedMcp}=require('../protected-mcp.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('real MCP calls remain closed throughout local authorization and disconnect revokes it',async t=>{
  let context,resolveAuthorization,calls=0;
  const server=createProtectedMcp({deploymentDirectory:path.resolve(__dirname),requestAuthorization:request=>{
    calls++;context=request;return new Promise(resolve=>{resolveAuthorization=resolve;});
  }});
  const client=new Client({name:'protected-test',version:'1'});
  const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport),client.connect(clientTransport)]);
  t.after(async()=>{await client.close();await server.close();});
  const call=async(name,args={})=>{const response=await client.callTool({name,arguments:args});return {error:response.isError===true,...JSON.parse(response.content[0].text)};};
  assert.equal((await call('send_line',{text:'before'})).error,true);
  assert.equal((await call('open_terminal')).state,'AWAITING_AUTHORIZATION');
  assert.equal((await call('open_terminal')).state,'AWAITING_AUTHORIZATION');
  await tick();assert.equal(calls,1);
  assert.equal((await call('read_terminal')).error,true);
  assert.equal((await call('read_artifact')).reason,'artifact_disabled');
  assert.equal((await call('send_line',{text:'during'})).error,true);
  resolveAuthorization({status:'local_confirmation',sessionId:context.sessionId,generation:context.generation,
    profileId:'mxcshell',workspace:path.resolve(__dirname),access:'ro',readonly:[]});
  await tick();
  const status=await call('terminal_status');
  assert.equal(status.state,'TERMINATED');
  assert.equal(status.reason,'local_confirmation_untrusted');
  assert.equal((await call('send_line',{text:'after'})).error,true);
  assert.equal((await call('read_artifact')).error,true);
  await client.close();await tick();
  assert.equal(context.signal.aborted,true);
});

test('default MCP prototype does not create a separate setup window',async t=>{
  const server=createProtectedMcp({deploymentDirectory:path.resolve(__dirname)});
  const client=new Client({name:'no-local-terminal-test',version:'1'});
  const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport),client.connect(clientTransport)]);
  t.after(async()=>{await client.close();await server.close();});
  const reply=await client.callTool({name:'open_terminal',arguments:{}});
  const result=JSON.parse(reply.content[0].text);
  assert.equal(result.state,'TERMINATED');
  assert.equal(result.reason,'local_terminal_not_attached');
});

test('an unfinished open request times out and revokes the session',async t=>{
  let revoked=0;
  const server=createProtectedMcp({openTimeoutMs:25,sessionFactory:()=>({
    open:()=>new Promise(()=>{}),revoke:()=>{revoked++;},status:()=>({state:'AWAITING_AUTHORIZATION'}),
    sendLine:()=>({status:'rejected'}),readTerminal:()=>({status:'rejected'}),readArtifact:()=>({status:'rejected'})
  })});
  const client=new Client({name:'timeout-test',version:'1'});
  const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport),client.connect(clientTransport)]);
  t.after(async()=>{await client.close();await server.close();});
  const result=await client.callTool({name:'open_terminal',arguments:{}});
  assert.equal(result.isError,true);
  assert.equal(JSON.parse(result.content[0].text).reason,'open_timeout');
  assert.equal(revoked,1);
});
test('unsupported approval reports only capability booleans and confirms no request was sent',async t=>{
  const server=createProtectedMcp({sessionFactory:()=>({
    open:async()=>({state:'FAILED',reason:'unsupported'}),revoke:()=>{},status:()=>({state:'FAILED'}),
    sendLine:()=>({status:'rejected'}),readTerminal:()=>({status:'rejected'}),readArtifact:()=>({status:'rejected'})
  })});
  const client=new Client({name:'diagnostic-test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const result=await client.callTool({name:'open_terminal',arguments:{},_meta:{'io.modelcontextprotocol/clientCapabilities':{elicitation:{form:{}},secret:'must-not-leak'}}});
  const value=JSON.parse(result.content[0].text);
  assert.equal(value.approval_diagnostic.initialization_form_declared,false);
  assert.equal(value.approval_diagnostic.request_form_declared,true);
  assert.equal(value.approval_diagnostic.elicitation_request_attempted,false);
  assert.doesNotMatch(JSON.stringify(value),/must-not-leak/);
});

test('activation cancellation is forwarded to the session',async t=>{
  let observed,started;const entered=new Promise(resolve=>{started=resolve;});
  const server=createProtectedMcp({sessionFactory:()=>({
    open:async()=>({}),revoke:()=>{},status:()=>({}),sendLine:()=>({status:'rejected'}),
    readTerminal:()=>({status:'rejected'}),readArtifact:()=>({status:'rejected'}),
    activate:async(_value,{signal})=>{observed=signal;started();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return {status:'rejected',reason:'activation_cancelled'};}
  })});
  const client=new Client({name:'cancel-activation-test',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const abort=new AbortController();
  const call=client.callTool({name:'activate_terminal',arguments:{sessionId:'shared-ps-Ab1234',generation:'00000000-0000-4000-8000-000000000000',workspace:path.resolve(__dirname),access:'ro',readonly:[]}},undefined,{signal:abort.signal});
  await entered;abort.abort();await assert.rejects(call);await tick();assert.equal(observed.aborted,true);
});
