#!/usr/bin/env node
// Session-scoped mode flags.
//
// Upstream keeps the active mode in one global file, ~/.claude/.ponytail-active,
// and rewrites it to the configured default on every SessionStart. With more than
// one window open that means a mode switch in either one follows the user into the
// other, and every new window drags the existing ones back to the default. These
// cover the session-keyed layout that replaces it, and the fallbacks that keep a
// harness which sends no session id behaving exactly as it did before.
//
// A separate file from hooks.test.js on purpose: this is the fork's own behaviour,
// so it stays out of the way of upstream's edits to the shared suite.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

// Same hygiene as hooks.test.js: a leaked var from the dev or CI shell would steer
// the runtime into the codex/copilot/qoder state directory and void every assertion.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.PLUGIN_DATA;
delete process.env.COPILOT_PLUGIN_DATA;
delete process.env.PONYTAIL_SUBAGENT_MATCHER;
delete process.env.QODER_SESSION_ID;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-session-'));
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }));

const home = path.join(temp, 'home');
const claudeDir = path.join(home, '.claude');
fs.mkdirSync(claudeDir, { recursive: true });

const SID_A = '11111111-2222-3333-4444-555555555555';
const SID_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const baseEnv = { HOME: home, USERPROFILE: home, PONYTAIL_DEFAULT_MODE: 'ultra' };

function run(script, input, env = {}) {
  return spawnSync(process.execPath, [path.join(root, 'hooks', script)], {
    env: { ...process.env, ...baseEnv, ...env },
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  });
}

const scoped = sid => path.join(claudeDir, 'modes', sid, 'ponytail');
const global_ = path.join(claudeDir, '.ponytail-active');
const read = p => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null);

// --- SessionStart writes under the session, not globally ---------------------
let r = run('ponytail-session-start.js', { session_id: SID_A, hook_event_name: 'SessionStart' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_A)), 'ultra', 'SessionStart must write the session-scoped flag');
assert.equal(fs.existsSync(global_), false, 'the global flag must not be written when a session id is known');

// --- a second session leaves the first alone ---------------------------------
r = run('ponytail-session-start.js', { session_id: SID_B, hook_event_name: 'SessionStart' },
  { PONYTAIL_DEFAULT_MODE: 'lite' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_B)), 'lite');
assert.equal(read(scoped(SID_A)), 'ultra', 'a new session must not rewrite another session\'s flag');

// --- a mode switch stays in the window it was typed in -----------------------
r = run('ponytail-mode-tracker.js', { session_id: SID_A, prompt: '/ponytail lite' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_A)), 'lite', '/ponytail lite must switch this session');
assert.equal(read(scoped(SID_B)), 'lite', 'and must not touch another session');

r = run('ponytail-mode-tracker.js', { session_id: SID_B, prompt: '/ponytail ultra' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_B)), 'ultra');
assert.equal(read(scoped(SID_A)), 'lite', 'the other window keeps the level it was set to');

// --- /ponytail off clears only this session ----------------------------------
r = run('ponytail-mode-tracker.js', { session_id: SID_A, prompt: '/ponytail off' });
assert.equal(r.status, 0, r.stderr);
assert.equal(fs.existsSync(scoped(SID_A)), false, '/ponytail off must clear this session\'s flag');
assert.equal(read(scoped(SID_B)), 'ultra', 'and must leave other sessions running');

// --- no session id at all falls back to the global flag ----------------------
// This is the compatibility path: a harness that sends no payload, or sends one
// without a session id, has to keep behaving exactly as it did before.
r = run('ponytail-session-start.js', { hook_event_name: 'SessionStart' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(global_), 'ultra', 'no session id must fall back to the global flag');

// --- transcript_path is named after the session, so it serves as a fallback --
fs.rmSync(global_, { force: true });
const SID_C = '99999999-8888-7777-6666-555555555555';
r = run('ponytail-session-start.js', {
  hook_event_name: 'SessionStart',
  transcript_path: path.join(claudeDir, 'projects', 'x', SID_C + '.jsonl'),
});
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_C)), 'ultra', 'transcript_path must stand in for a missing session_id');
assert.equal(fs.existsSync(global_), false);

// --- a session id that is not one is refused before it reaches a path --------
fs.rmSync(global_, { force: true });
for (const evil of ['../../escape', 'a/b', 'short', '..', '']) {
  r = run('ponytail-session-start.js', { session_id: evil, hook_event_name: 'SessionStart' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(global_), 'ultra', `a session id of ${JSON.stringify(evil)} must fall back, not build a path`);
  fs.rmSync(global_, { force: true });
}
assert.equal(fs.existsSync(path.join(claudeDir, 'modes', '..')), true); // sanity: modes/ exists
assert.equal(fs.existsSync(path.join(home, 'escape')), false, 'no flag may be written outside the modes tree');

// --- a stale global flag is cleared once a session owns one ------------------
// Otherwise a statusline that finds no session flag falls back to the global one
// and lights a badge for a window that has ponytail switched off.
fs.writeFileSync(global_, 'full');
const SID_D = 'deadbeef-0000-1111-2222-333333333333';
r = run('ponytail-session-start.js', { session_id: SID_D, hook_event_name: 'SessionStart' });
assert.equal(r.status, 0, r.stderr);
assert.equal(read(scoped(SID_D)), 'ultra');
assert.equal(fs.existsSync(global_), false, 'the stale global flag must be removed, not left to mislead');

// --- old session directories are swept, the live one is not ------------------
const oldSid = 'ffffffff-0000-0000-0000-000000000000';
fs.mkdirSync(path.dirname(scoped(oldSid)), { recursive: true });
fs.writeFileSync(scoped(oldSid), 'full');
const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
fs.utimesSync(path.dirname(scoped(oldSid)), longAgo, longAgo);

r = run('ponytail-session-start.js', { session_id: SID_A, hook_event_name: 'SessionStart' });
assert.equal(r.status, 0, r.stderr);
assert.equal(fs.existsSync(path.dirname(scoped(oldSid))), false, 'a month-old session directory must be swept');
assert.equal(read(scoped(SID_A)), 'ultra', 'the session doing the sweeping must survive it');
assert.equal(read(scoped(SID_B)), 'ultra', 'and so must every session touched recently');

// --- the sweep takes our flag and leaves everyone else's ---------------------
// modes/<session_id>/ is shared: caveman keeps `caveman` there and fankeel keeps
// `fankeel` and `fankeel.lead`. Removing the directory recursively took their
// state with ours, which surfaced only as the other plugin looking broken.
const sharedSid = 'eeeeeeee-0000-0000-0000-000000000000';
const sharedDir = path.dirname(scoped(sharedSid));
fs.mkdirSync(sharedDir, { recursive: true });
fs.writeFileSync(scoped(sharedSid), 'full');
fs.writeFileSync(path.join(sharedDir, 'fankeel'), 'build\n');
fs.writeFileSync(path.join(sharedDir, 'fankeel.lead'), 'word=build\n');
// Last, because writing the files above is itself what bumps the directory's mtime.
fs.utimesSync(sharedDir, longAgo, longAgo);

r = run('ponytail-session-start.js', { session_id: SID_A, hook_event_name: 'SessionStart' });
assert.equal(r.status, 0, r.stderr);
assert.equal(fs.existsSync(scoped(sharedSid)), false, 'our own stale flag must still be swept');
assert.equal(fs.readFileSync(path.join(sharedDir, 'fankeel'), 'utf8'), 'build\n',
  "another plugin's flag is not ours to delete");
assert.equal(fs.existsSync(path.join(sharedDir, 'fankeel.lead')), true,
  'nor is anything else it keeps beside it');
assert.equal(fs.existsSync(sharedDir), true,
  'and the directory stays as long as someone else is still using it');

// --- the flag is never written through a symlink -----------------------------
// The flag lives in a user-writable directory; following a link there would turn
// each mode switch into a clobber of whatever it points at.
const SID_E = 'cafecafe-0000-1111-2222-333333333333';
const victim = path.join(temp, 'victim.txt');
fs.writeFileSync(victim, 'do not overwrite');
fs.mkdirSync(path.dirname(scoped(SID_E)), { recursive: true });
let symlinked = true;
try {
  fs.symlinkSync(victim, scoped(SID_E));
} catch (e) {
  symlinked = false; // unprivileged Windows can't create symlinks; skip rather than fail
}
if (symlinked) {
  r = run('ponytail-session-start.js', { session_id: SID_E, hook_event_name: 'SessionStart' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'do not overwrite', 'a symlinked flag must be refused, not followed');
}

console.log('session-scope checks passed');
