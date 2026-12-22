'use strict';

const fs = require('node:fs');
const path = require('node:path');

function isLocalAbsolute(value) {
  return typeof value === 'string' && path.isAbsolute(value) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value));
}

// The profile is constructed by trusted local controller code, never from an
// MCP request. Runtime readiness and authorization are separate contracts.
function createMxcshellProfile({ executablePath, spawnPty } = {}) {
  if (!isLocalAbsolute(executablePath) ||
      path.basename(executablePath).toLowerCase() !== 'mxcshell.exe') {
    throw new Error('MXCShell requires an absolute local mxcshell.exe path.');
  }
  if (spawnPty !== undefined && typeof spawnPty !== 'function') throw new Error('Invalid PTY launcher.');
  const launch = spawnPty ?? ((...args) => require('node-pty').spawn(...args));
  const configuredExecutable = path.resolve(executablePath);

  function canonicalFile(file) {
    const resolved = fs.realpathSync(file);
    if (!isLocalAbsolute(resolved)) throw new Error('Runtime deployment must be on a local drive.');
    if (!fs.statSync(resolved).isFile()) throw new Error('Runtime deployment must contain regular files.');
    return resolved;
  }
  function canonicalDirectory(dir) {
    if (!isLocalAbsolute(dir)) throw new Error('Workspace must be an absolute local directory.');
    const resolved = fs.realpathSync(dir);
    if (!isLocalAbsolute(resolved)) throw new Error('Workspace must resolve to a local directory.');
    if (!fs.statSync(resolved).isDirectory()) throw new Error('Workspace must be a directory.');
    return resolved;
  }
  function contains(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  }
  function start({ workspace, access, readonly = [] }, { cols = 80, rows = 25, env = process.env, readyChannel, args: templateArgs, cwd } = {}) {
    if (!['ro', 'rw'].includes(access)) throw new Error('Access must be ro or rw.');
    if (!Array.isArray(readonly) || readonly.some(item => typeof item !== 'string')) throw new Error('Invalid read-only references.');
    if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows < 1) throw new Error('Invalid terminal dimensions.');
    if (readyChannel !== undefined && (!readyChannel || typeof readyChannel.pipe !== 'string' ||
        !/^\\\\\.\\pipe\\mxcshell-ready-[a-f0-9]{32}$/.test(readyChannel.pipe) ||
        !/^[a-f0-9]{64}$/.test(readyChannel.context || ''))) throw new Error('Invalid local readiness channel.');
    const executable = canonicalFile(configuredExecutable);
    if (path.basename(executable).toLowerCase() !== 'mxcshell.exe') throw new Error('Runtime must resolve to mxcshell.exe.');
    const deployment = path.dirname(executable);
    const worker = canonicalFile(path.join(deployment, 'artifact-worker.exe'));
    if (path.dirname(worker).toLowerCase() !== deployment.toLowerCase()) throw new Error('Worker must reside in the runtime deployment directory.');
    const root = canonicalDirectory(workspace);
    const references = readonly.map(canonicalDirectory);
    if (access === 'rw' && contains(root, deployment)) throw new Error('Writable workspace must exclude the runtime deployment.');
    if (references.some(reference => contains(root, reference) || contains(reference, root))) {
      throw new Error('Read-only references must not overlap the workspace.');
    }
    const args = templateArgs===undefined?['open']:Array.isArray(templateArgs)?[...templateArgs]:[];
    if(args[0]!=='open'||args.some(arg=>typeof arg!=='string')||args.some(arg=>['--verify-worker','--ready-pipe','--ready-context'].includes(arg)))throw new Error('Invalid MXCShell template arguments.');
    if(templateArgs===undefined){args.push('--workspace',root,'--access',access);for(const reference of references)args.push('--readonly',reference);}
    if (readyChannel) args.splice(1,0,'--verify-worker','--ready-pipe',readyChannel.pipe,'--ready-context',readyChannel.context);
    const workingDirectory=cwd===undefined?deployment:canonicalDirectory(cwd);
    const childEnv = { ...env };
    for (const name of Object.keys(childEnv)) {
      if (/^SHARED_TERMINAL_(?:.*(?:KEY|TOKEN|SECRET)|NEW_ID)$/i.test(name)) delete childEnv[name];
    }
    const terminal = launch(executable, args, { cwd:workingDirectory, cols, rows, env:childEnv });
    // Spawn success and a live process do not establish isolation or readiness.
    return { terminal, profileId:'mxcshell', ready:false };
  }
  return Object.freeze({ id:'mxcshell', start });
}

module.exports = { createMxcshellProfile };
