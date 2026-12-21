'use strict';
if(process.env.LOCAL_TAB_TEST==='1')require('node:fs').writeFileSync(require('node:path').join(process.cwd(),'fake-agent.pid'),String(process.pid));
process.stdout.write('FAKE_AGENT_STARTED\r\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data',text=>{if(text.includes('EXIT'))process.exit(0);else process.stdout.write('RECEIVED:'+text);});
