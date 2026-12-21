'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createSessionController}=require('../session-controller.cjs');

function makeFixture({verifyRuntime=async()=>true,startRuntime,validationTimeoutMs=15000,stopTimeoutMs=5000}={}) {
  const sessionId='shared-ps-Ab1234',generation=randomUUID();
  const writes=[];
  let exitCallback=()=>{};
  let kills=0;
  const runtime={write:value=>writes.push(value),kill:()=>{kills++;},onExit:callback=>{exitCallback=callback;}};
  let launches=0;
  const controller=createSessionController({sessionId,generation,verifyRuntime,validationTimeoutMs,stopTimeoutMs,
    startRuntime:startRuntime??(()=>{launches++;return {profileId:'mxcshell',ready:false,terminal:runtime};})});
  const confirmation={status:'local_selection',sessionId,generation,profileId:'mxcshell',workspace:'C:\\work',access:'unrestricted',readonly:[],profileKind:'template',readiness:'process-started',executable:'C:\\program.exe',cwd:'C:\\work',inputs:{references:['C:\\reference']},args:['open']};
  return {controller,confirmation,runtime,writes,exit:event=>exitCallback(event),kills:()=>kills,launches:()=>launches};
}
function locallyConfirm(f) {
  assert.equal(f.controller.beginLocalAuthorization().state,'AWAITING_AUTHORIZATION');
  assert.equal(f.controller.acceptLocalConfirmation(f.confirmation).state,'STARTING_RUNTIME');
}
function accept(c,challenge) {return c.resolveApproval({...challenge,action:'accept'});}

test('all pre-READY inputs are rejected, never queued, and approval is bound to the session', async()=>{
  let finish;
  const f=makeFixture({verifyRuntime:()=>new Promise(resolve=>{finish=resolve;})});
  const c=f.controller;
  assert.equal(c.sendLine('before-init').reason,'session_not_ready');
  c.beginLocalAuthorization();
  assert.equal(c.sendLine('before-local').reason,'session_not_ready');
  assert.equal(c.resolveApproval({action:'accept'}).status,'rejected');
  c.acceptLocalConfirmation(f.confirmation);
  assert.equal(c.sendLine('before-start').reason,'session_not_ready');
  const pending=c.startAndValidate();
  assert.equal(c.status().state,'VALIDATING_RUNTIME');
  assert.equal(c.sendLine('before-verify').reason,'session_not_ready');
  finish(true);
  const awaiting=await pending;
  assert.equal(awaiting.state,'AWAITING_REMOTE_APPROVAL');
  assert.equal(c.sendLine('before-approval').reason,'session_not_ready');
  assert.equal(c.resolveApproval({...awaiting.challenge,nonce:'wrong',action:'accept'}).reason,'stale_approval');
  assert.equal(c.status().state,'AWAITING_REMOTE_APPROVAL');
  assert.equal(accept(c,awaiting.challenge).state,'READY');
  assert.equal(c.sendLine('actual').status,'accepted');
  assert.deepEqual(f.writes,['actual\r']);
  assert.equal(f.launches(),1);
});

test('stale local or remote confirmations cannot authorize another session', async()=>{
  const first=makeFixture(),second=makeFixture();
  first.controller.beginLocalAuthorization();
  assert.equal(first.controller.acceptLocalConfirmation({...first.confirmation,generation:randomUUID()}).reason,'invalid_confirmation');
  assert.equal(first.controller.status().state,'AWAITING_AUTHORIZATION');
  first.controller.acceptLocalConfirmation(first.confirmation);
  locallyConfirm(second);
  const a=await first.controller.startAndValidate();
  const b=await second.controller.startAndValidate();
  assert.equal(accept(second.controller,a.challenge).reason,'stale_approval');
  assert.equal(second.controller.status().state,'AWAITING_REMOTE_APPROVAL');
  assert.equal(accept(second.controller,b.challenge).state,'READY');
});

test('revoking during verification cannot later reopen the gate', async()=>{
  let finish;
  const f=makeFixture({verifyRuntime:()=>new Promise(resolve=>{finish=resolve;})});
  locallyConfirm(f);
  const pending=f.controller.startAndValidate();
  assert.equal(f.controller.revoke().state,'REVOKING');
  assert.equal(f.controller.sendLine('blocked').reason,'session_terminated');
  assert.equal(f.kills(),1);
  f.exit({exitCode:0});
  assert.equal(f.controller.status().state,'TERMINATED');
  finish(true);
  assert.equal((await pending).state,'TERMINATED');
  assert.deepEqual(f.writes,[]);
});

test('failed verification or declined approval closes the gate and stops the runtime', async()=>{
  const failed=makeFixture({verifyRuntime:async()=>false});
  locallyConfirm(failed);
  assert.equal((await failed.controller.startAndValidate()).state,'FAILED');
  assert.equal(failed.kills(),1);
  assert.equal(failed.controller.sendLine('blocked').status,'rejected');
  const declined=makeFixture();
  locallyConfirm(declined);
  const request=await declined.controller.startAndValidate();
  assert.equal(declined.controller.resolveApproval({...request.challenge,action:'decline'}).state,'FAILED');
  assert.equal(declined.kills(),1);
  assert.equal(declined.controller.sendLine('blocked').status,'rejected');
});

test('runtime exit and revoke prevent later input; invalid lines never reach PTY', async()=>{
  const f=makeFixture();locallyConfirm(f);
  const request=await f.controller.startAndValidate();accept(f.controller,request.challenge);
  for(const text of ['', 'two\nlines', 'x'.repeat(8193)]) assert.equal(f.controller.sendLine(text).reason,'invalid_input');
  assert.equal(f.controller.sendLine('REVIEW_DONE').status,'accepted');
  assert.equal(f.controller.status().state,'READY');
  f.exit({exitCode:0});
  assert.equal(f.controller.status().state,'TERMINATED');
  assert.equal(f.controller.sendLine('later').reason,'session_terminated');
  assert.deepEqual(f.writes,['REVIEW_DONE\r']);
  const g=makeFixture();locallyConfirm(g);
  const next=await g.controller.startAndValidate();accept(g.controller,next.challenge);
  assert.equal(g.controller.revoke().state,'REVOKING');
  assert.equal(g.controller.revoke().state,'REVOKING');assert.equal(g.kills(),1);
  assert.equal(g.controller.sendLine('blocked').status,'rejected');
  g.exit({exitCode:0});
  assert.equal(g.controller.status().state,'TERMINATED');
});

test('invalid runtime handle and write errors fail closed without a fallback', async()=>{
  let killed=0;
  const broken=makeFixture({startRuntime:()=>({profileId:'wrong',ready:false,terminal:{kill:()=>{killed++;}}})});
  locallyConfirm(broken);
  assert.equal((await broken.controller.startAndValidate()).state,'FAILED');
  assert.equal(killed,1);
  const f=makeFixture();locallyConfirm(f);
  const request=await f.controller.startAndValidate();accept(f.controller,request.challenge);
  f.runtime.write=()=>{throw new Error('broken PTY');};
  assert.equal(f.controller.sendLine('blocked').reason,'runtime_unavailable');
  assert.equal(f.controller.status().state,'FAILED');
  assert.equal(f.kills(),1);
});

test('validation timeout closes the gate and stops the runtime', async()=>{
  const f=makeFixture({verifyRuntime:()=>new Promise(()=>{}),validationTimeoutMs:20});
  locallyConfirm(f);
  const result=await f.controller.startAndValidate();
  assert.equal(result.state,'FAILED');
  assert.equal(result.failure,'runtime_validation_timeout');
  assert.equal(f.kills(),1);
  assert.equal(f.controller.sendLine('blocked').status,'rejected');
});

test('authorization is copied and a late verification rejection cannot revive a revoked session', async()=>{
  let rejectVerification,verifiedAuthorization,verifierInput;
  const f=makeFixture({verifyRuntime:input=>{verifierInput=input;verifiedAuthorization=input.authorization;return new Promise((_,reject)=>{rejectVerification=reject;});}});
  locallyConfirm(f);
  f.confirmation.inputs.references.push('C:\\added-later');
  const pending=f.controller.startAndValidate();
  assert.deepEqual(verifiedAuthorization.inputs.references,['C:\\reference']);
  assert.equal('runtime' in verifierInput,false);
  assert.ok(Object.isFrozen(verifierInput.runtimeIdentity));
  f.controller.revoke();
  f.exit({exitCode:0});
  rejectVerification(new Error('late failure'));
  assert.equal((await pending).state,'TERMINATED');
  assert.deepEqual(f.writes,[]);
});

test('runtime exit during verification aborts the pending validation', async()=>{
  let signal;
  const f=makeFixture({verifyRuntime:input=>{signal=input.signal;return new Promise(()=>{});}});
  locallyConfirm(f);
  const pending=f.controller.startAndValidate();
  f.exit({exitCode:1});
  assert.equal(signal.aborted,true);
  assert.equal((await pending).state,'FAILED');
  assert.equal(f.controller.sendLine('blocked').status,'rejected');
});

test('a runtime stop failure remains closed', async()=>{
  const f=makeFixture();locallyConfirm(f);
  const request=await f.controller.startAndValidate();accept(f.controller,request.challenge);
  f.runtime.kill=()=>{throw new Error('stop failed');};
  const result=f.controller.revoke();
  assert.equal(result.state,'FAILED');
  assert.equal(result.failure,'runtime_stop_failed');
  assert.equal(f.controller.sendLine('blocked').status,'rejected');
});

test('a failed verification reports if the runtime could not be stopped', async()=>{
  const f=makeFixture({verifyRuntime:async()=>false});locallyConfirm(f);
  f.runtime.kill=()=>{throw new Error('stop failed');};
  const result=await f.controller.startAndValidate();
  assert.equal(result.state,'FAILED');assert.equal(result.failure,'runtime_stop_failed');
  assert.equal(f.controller.sendLine('blocked').status,'rejected');
});

test('unobserved runtime termination times out without reopening the gate', async()=>{
  const f=makeFixture({stopTimeoutMs:20});locallyConfirm(f);
  const request=await f.controller.startAndValidate();accept(f.controller,request.challenge);
  assert.equal(f.controller.revoke().state,'REVOKING');
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(f.controller.status().state,'FAILED');
  assert.equal(f.controller.status().failure,'runtime_stop_timeout');
  assert.equal(f.controller.sendLine('blocked').status,'rejected');
});
