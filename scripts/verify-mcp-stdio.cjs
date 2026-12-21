// Read-only MCP handshake: no terminal tool is invoked.
const { spawn } = require('node:child_process');
const path = require('node:path');
const node = process.execPath;
const script = path.join(__dirname, '..', 'server.cjs');
const child = spawn(node, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
let pending = '';
let errors = '';
let done = false;
const timer = setTimeout(() => {
  console.error('MCP handshake timed out');
  child.stdin.end();
  child.kill();
  process.exitCode = 1;
}, 10000);
child.stderr.on('data', chunk => { errors += chunk.toString(); });
child.stdout.on('data', chunk => {
  pending += chunk.toString();
  while (pending.includes('\n')) {
    const index = pending.indexOf('\n');
    const line = pending.slice(0, index);
    pending = pending.slice(index + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.error) throw new Error(JSON.stringify(msg.error));
    if (msg.id === 1) {
      if (!msg.result?.protocolVersion) throw new Error('Initialize response missing protocolVersion');
      child.stdin.write(JSON.stringify({jsonrpc:'2.0', method:'notifications/initialized'}) + '\n');
      child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/list'}) + '\n');
    } else if (msg.id === 2) {
      const names = msg.result.tools.map(tool => tool.name);
      if (!names.includes('open_terminal') || !names.includes('activate_terminal') || !names.includes('read_terminal') || !names.includes('send_line')) throw new Error('Expected terminal tools missing');
      done = true;
      clearTimeout(timer);
      console.log('MCP initialize and tools/list passed: ' + names.join(', '));
      child.stdin.end();
    }
  }
});
child.on('error', error => { clearTimeout(timer); console.error(error.message); process.exitCode = 1; });
child.on('exit', code => {
  clearTimeout(timer);
  if (!done || code !== 0) {
    console.error('MCP exited unexpectedly with code ' + code + ': ' + errors);
    process.exitCode = 1;
  }
});
child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'readonly-test',version:'1.0'}}}) + '\n');
