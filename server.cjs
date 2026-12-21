'use strict';
const path = require('node:path');

// A client may override the configuration with an absolute path.
if (!process.env.SHARED_TERMINAL_PROFILES) {
  process.env.SHARED_TERMINAL_PROFILES = path.join(__dirname, 'scripts', 'profiles.json');
}
require('./mcp-mxcshell.cjs');
