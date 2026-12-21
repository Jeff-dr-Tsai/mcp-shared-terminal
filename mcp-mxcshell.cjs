'use strict';
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {createProtectedMcp}=require('./protected-mcp.cjs');
const {createLocalMxcshellSession}=require('./local-mxcshell-session.cjs');
const {createCapabilityObserver,observeTransport}=require('./mcp-capability-observer.cjs');
const {loadAgentProfiles}=require('./agent-tui-profile.cjs');

// Profile commands are selected only by local configuration, never by an MCP call.
const observer=createCapabilityObserver();
const agentProfiles=loadAgentProfiles(process.env.SHARED_TERMINAL_PROFILES);
const server=createProtectedMcp({sessionFactory:createLocalMxcshellSession,agentProfiles,capabilityObserver:observer,multiSession:true});
server.connect(observeTransport(new StdioServerTransport(),observer)).catch(error=>{process.stderr.write(`MCP startup failed: ${error.message}\n`);process.exitCode=1;});
