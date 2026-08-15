#!/usr/bin/env node
// ponytail — SessionStart entry point
//
// Resolves the session id that scopes the mode flag, then runs the activation hook.
//
// This lives in its own file so that ponytail-activate.js stays the straight-line
// module it has always been — it does its work at require time, and needs no change
// at all to become session-scoped. Reading stdin there instead would mean wrapping
// its whole body in a callback, re-indenting a file upstream actively edits.
//
// The read has to be asynchronous. A synchronous one blocks until EOF, and on
// Windows the PowerShell wrapper Claude Code runs hooks through can swallow the
// pipe so EOF never arrives (#443) — which would stall session start until the hook
// timeout rather than merely losing the session id.

const { pruneSessions, sessionIdFrom, useSession } = require('./ponytail-runtime');

let input = '';
let done = false;

function finish() {
  if (done) return;
  done = true;
  // No usable payload leaves the session id null, which keeps the legacy global
  // flag path — the exact behaviour this hook had before it was session-scoped.
  try {
    // Strip the UTF-8 BOM some shells prepend when piping; it breaks JSON.parse.
    // By code point rather than by regex literal, so the character never has to
    // survive a round trip through an editor that might normalise it away.
    if (input.charCodeAt(0) === 0xFEFF) input = input.slice(1);
    useSession(sessionIdFrom(JSON.parse(input)));
  } catch (e) {
    useSession(null);
  }
  // Before activation, not after: activate exits the process outright when the
  // configured mode is off, and the sweep should still happen on those sessions.
  try { pruneSessions(); } catch (e) { /* best-effort */ }
  require('./ponytail-activate.js');
}

process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', finish);
// Never hang the session — the contract every ponytail lifecycle hook follows. The
// timer is unref'd so the normal path, where 'end' fires first, pays no latency.
process.stdin.on('error', () => { finish(); process.exit(0); });
setTimeout(() => { finish(); process.exit(0); }, 1000).unref();
