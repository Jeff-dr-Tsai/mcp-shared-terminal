'use strict';
const {randomBytes,createHash} = require('node:crypto');

// Only trusted local controller code may call these methods. In particular,
// neither the validation result nor approval callback is an MCP input.
function createSessionController({sessionId,generation,startRuntime,verifyRuntime,validationTimeoutMs=15000,stopTimeoutMs=5000,awaitingState='AWAITING_REMOTE_APPROVAL'}) {
  if (!/^shared-ps-[a-zA-Z0-9]{6}$/.test(sessionId || '') ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(generation || '') ||
      typeof startRuntime !== 'function' || typeof verifyRuntime !== 'function' || !['AWAITING_REMOTE_APPROVAL','AWAITING_APP_ACTIVATION'].includes(awaitingState) ||
      !Number.isInteger(validationTimeoutMs) || validationTimeoutMs < 1 || validationTimeoutMs > 120000 ||
      !Number.isInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 120000) throw new Error('Invalid trusted controller configuration.');
  let state='INITIALIZING';
  let authorization=null;
  let runtime=null;
  let challenge=null;
  let failure=null;
  let validationAbort=null;
  let stopTimer=null;
  const status=()=>({sessionId,generation,state,...(failure ? {failure} : {})});
  const denied=reason=>({status:'rejected',reason,state});

  function stopRuntime() {
    validationAbort?.abort();
    if (!runtime) return true;
    try { runtime.kill(); return true; } catch { return false; }
  }
  function fail(reason) {
    if (state === 'TERMINATED' || state === 'FAILED') return;
    state='FAILED'; failure=reason; challenge=null;
    if (!stopRuntime()) failure='runtime_stop_failed';
  }
  function beginLocalAuthorization() {
    if (state !== 'INITIALIZING') return denied('invalid_state');
    state='AWAITING_AUTHORIZATION';
    return status();
  }
  function acceptLocalConfirmation(value) {
    if (state !== 'AWAITING_AUTHORIZATION') return denied('invalid_state');
    const declared=value?.declared_context;
    if(declared!==undefined&&(!declared||typeof declared!=='object'||Array.isArray(declared)||declared.source!=='profile_inputs'||declared.verification!=='not_verified'||typeof declared.workspace!=='string'||!declared.workspace||typeof declared.access!=='string'||!declared.access||!Array.isArray(declared.readonly)||declared.readonly.length>8||declared.readonly.some(item=>typeof item!=='string'||!item)))return denied('invalid_confirmation');
    if (!value || value.status!=='local_selection' || value.sessionId !== sessionId || value.generation !== generation ||
        typeof value.profileId !== 'string' || !value.profileId || typeof value.workspace !== 'string' || !value.workspace ||
        !(value.profileKind==='template'&&value.readiness==='process-started'&&value.access==='unrestricted'&&
          typeof value.executable==='string'&&!!value.executable&&typeof value.cwd==='string'&&!!value.cwd&&value.inputs&&typeof value.inputs==='object'&&!Array.isArray(value.inputs)&&
          Object.values(value.inputs).every(x=>typeof x==='string'||Array.isArray(x)&&x.every(y=>typeof y==='string'))&&Array.isArray(value.args)&&value.args.every(x=>typeof x==='string')) || !Array.isArray(value.readonly) ||
        value.readonly.length > 8 || value.readonly.some(item=>typeof item !== 'string' || !item)) return denied('invalid_confirmation');
    authorization=Object.freeze({sessionId,generation,profileId:value.profileId,workspace:value.workspace,
      access:value.access,readonly:Object.freeze([...value.readonly]),profileKind:'template',readiness:value.readiness,executable:value.executable,cwd:value.cwd,
      inputs:Object.freeze(Object.fromEntries(Object.entries(value.inputs).map(([key,item])=>[key,Array.isArray(item)?Object.freeze([...item]):item]))),args:Object.freeze([...value.args]),
      ...(declared!==undefined?{declared_context:Object.freeze({source:declared.source,verification:declared.verification,workspace:declared.workspace,access:declared.access,readonly:Object.freeze([...declared.readonly])})}:{})});
    state='STARTING_RUNTIME';
    return status();
  }
  async function startAndValidate() {
    if (state !== 'STARTING_RUNTIME') return denied('invalid_state');
    let timedOut=false;
    try {
      const launched=startRuntime(authorization);
      if (!launched || launched.profileId !== authorization.profileId || launched.ready !== false ||
          !launched.terminal || typeof launched.terminal.write !== 'function' ||
          typeof launched.terminal.kill !== 'function' || typeof launched.terminal.onExit !== 'function') {
        if (typeof launched?.terminal?.kill === 'function') { try { launched.terminal.kill(); } catch {} }
        throw new Error('Invalid runtime handle.');
      }
      runtime=launched.terminal;
      const thisRuntime=runtime;
      if (state !== 'STARTING_RUNTIME') {
        if (!stopRuntime()) { state='FAILED'; failure='runtime_stop_failed'; }
        runtime=null;
        return status();
      }
      thisRuntime.onExit(event=>{
        if (runtime !== thisRuntime) return;
        if (stopTimer) { clearTimeout(stopTimer); stopTimer=null; }
        validationAbort?.abort();
        runtime=null; challenge=null;
        if (state === 'REVOKING') state='TERMINATED';
        else if (!['FAILED','TERMINATED'].includes(state)) {
          if (state === 'READY' && event?.exitCode === 0) state='TERMINATED';
          else { state='FAILED'; failure='runtime_exited'; }
        }
      });
      if (state !== 'STARTING_RUNTIME') return status();
      state='VALIDATING_RUNTIME';
      // The injected verifier must use a future trusted runtime channel. A
      // prompt, PID, timeout, or self-declared boolean is not sufficient.
      const controller=new AbortController();
      validationAbort=controller;
      const timer=setTimeout(()=>{timedOut=true;controller.abort();},validationTimeoutMs);
      let abortHandler;
      let verified;
      try {
        const aborted=new Promise((_,reject)=>{
          abortHandler=()=>reject(new Error('Validation cancelled.'));
          controller.signal.addEventListener('abort',abortHandler,{once:true});
        });
        const runtimeIdentity=Object.freeze({pid:Number.isInteger(thisRuntime.pid) ? thisRuntime.pid : null});
        const verification=controller.signal.aborted ? Promise.resolve(false) : Promise.resolve(verifyRuntime({sessionId,generation,authorization,runtimeIdentity,signal:controller.signal}));
        verified=await Promise.race([verification,aborted]);
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort',abortHandler);
        if (validationAbort === controller) validationAbort=null;
      }
      if (state !== 'VALIDATING_RUNTIME' || runtime !== thisRuntime) return status();
      if (verified !== true) { fail('runtime_validation_failed'); return status(); }
      const authorizationHash=createHash('sha256').update(JSON.stringify(authorization)).digest('hex');
      challenge=Object.freeze({sessionId,generation,authorizationHash,nonce:randomBytes(32).toString('hex')});
      state=awaitingState;
      return { ...status(), challenge, authorization };
    } catch {
      if (!['REVOKING','TERMINATED','FAILED'].includes(state)) fail(timedOut ? 'runtime_validation_timeout' : 'runtime_start_or_validation_failed');
      return status();
    }
  }
  function resolveApproval(value) {
    if (state !== awaitingState) return denied('invalid_state');
    if (!value || !challenge || value.sessionId !== challenge.sessionId || value.generation !== challenge.generation ||
        value.authorizationHash !== challenge.authorizationHash || value.nonce !== challenge.nonce) return denied('stale_approval');
    if (value.action !== 'accept') { fail('remote_approval_not_accepted'); return status(); }
    challenge=null; state='READY';
    return status();
  }
  function sendLine(text) {
    if (state !== 'READY' || !runtime) return denied(['TERMINATED','FAILED','REVOKING'].includes(state) ? 'session_terminated' : 'session_not_ready');
    if (typeof text !== 'string' || !text.length || text.length > 8192 || /[\x00-\x1f\x7f-\x9f]/u.test(text)) return denied('invalid_input');
    try {
      // No await and no queue between state check and handoff in this owner.
      const target=runtime;
      target.write(text + '\r');
      if (state !== 'READY' || runtime !== target) return denied('runtime_unavailable');
      return {status:'accepted',state};
    } catch {
      fail('runtime_write_failed');
      return denied('runtime_unavailable');
    }
  }
  function revoke() {
    if (['REVOKING','TERMINATED','FAILED'].includes(state)) return status();
    challenge=null;
    state='REVOKING';
    if (!runtime) { state='TERMINATED'; return status(); }
    if (!stopRuntime()) { state='FAILED'; failure='runtime_stop_failed'; }
    else if (state === 'REVOKING') {
      stopTimer=setTimeout(()=>{ if (state === 'REVOKING') {state='FAILED';failure='runtime_stop_timeout';} },stopTimeoutMs);
      stopTimer.unref();
    }
    return status();
  }
  return Object.freeze({status,beginLocalAuthorization,acceptLocalConfirmation,startAndValidate,resolveApproval,sendLine,revoke});
}
module.exports={createSessionController};
