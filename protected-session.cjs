'use strict';
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { createSessionController } = require('./session-controller.cjs');

// Experimental local composition. Do not attach this to the legacy bridge:
// its writable .input queue and host shell bypass this controller entirely.
function createProtectedSession({ deploymentDirectory, requestAuthorization } = {}) {
  if (typeof deploymentDirectory !== 'string' || !path.isAbsolute(deploymentDirectory) ||
      (requestAuthorization !== undefined && typeof requestAuthorization !== 'function')) throw new Error('Invalid local configuration.');
  const sessionId = `shared-ps-${randomBytes(3).toString('hex')}`;
  const generation = randomUUID();
  const abort = new AbortController();
  let started = false;
  let failure = null;
  const controller = createSessionController({
    sessionId, generation,
    // Neither terminal output nor a successful spawn is trusted readiness.
    // Runtime integration remains intentionally unavailable in this prototype.
    startRuntime: () => { throw new Error('Trusted runtime integration unavailable.'); },
    verifyRuntime: async () => false,
  });
  function status() {
    return { ...controller.status(), integration:'blocked_pending_local_trust_and_runtime', ...(failure ? { reason:failure } : {}) };
  }
  function open() {
    if (started || abort.signal.aborted) return status();
    started = true;
    controller.beginLocalAuthorization();
    // Local terminal ownership and remote input isolation have not been wired
    // yet. Do not start a separate window or accept remote-supplied setup.
    if (!requestAuthorization) {
      failure='local_terminal_not_attached';
      controller.revoke();
      return status();
    }
    Promise.resolve().then(async () => {
      if (abort.signal.aborted) return;
      const confirmation = await requestAuthorization({sessionId,generation,deploymentDirectory,signal:abort.signal});
      if (abort.signal.aborted || controller.status().state !== 'AWAITING_AUTHORIZATION') return;
      if (confirmation?.status !== 'local_confirmation') {
        failure = confirmation?.status === 'cancelled' ? 'local_authorization_cancelled' : 'local_authorization_failed';
        controller.revoke();
        return;
      }
      // The current terminal does not establish that a human made the selection.
      // Do not feed its result to the controller as trusted authorization.
      failure = 'local_confirmation_untrusted';
      controller.revoke();
    }).catch(() => {
      if (!abort.signal.aborted) { failure = 'local_authorization_failed'; controller.revoke(); }
    });
    return status();
  }
  function revoke() { abort.abort(); controller.revoke(); return status(); }
  function sendLine(text) { return controller.sendLine(text); }
  function readTerminal() { return { status:'rejected',reason:'session_not_ready' }; }
  function readArtifact() { return { status:'rejected',reason:'artifact_disabled' }; }
  return Object.freeze({open,status,revoke,sendLine,readTerminal,readArtifact});
}
module.exports = { createProtectedSession };
