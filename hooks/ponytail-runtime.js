const fs = require('fs');
const path = require('path');
const os = require('os');
const { getClaudeDir, getConfigDir } = require('./ponytail-config');

const STATE_FILE = '.ponytail-active';

// ponytail: VS Code Copilot never sets COPILOT_PLUGIN_DATA — it only injects
// CLAUDE_PLUGIN_ROOT, pointed at an install path under .vscode/agent-plugins/
// (#528). Without this fallback isCopilot was false, so ponytail assumed
// native Claude Code and emitted the statusline nudge, which VS Code Copilot
// doesn't read.
function isVsCodeCopilotRoot(pluginRoot) {
  if (!pluginRoot) return false;
  return pluginRoot.split(/[\\/]+/).includes('agent-plugins') &&
    pluginRoot.toLowerCase().includes('.vscode');
}

const isCopilot = Boolean(process.env.COPILOT_PLUGIN_DATA) ||
  isVsCodeCopilotRoot(process.env.CLAUDE_PLUGIN_ROOT);
const isCodex = !isCopilot && Boolean(process.env.PLUGIN_DATA);
const isQoder = !isCopilot && !isCodex && Boolean(process.env.QODER_SESSION_ID);

let stateDir = getClaudeDir();
if (isCodex) stateDir = process.env.PLUGIN_DATA;
// COPILOT_PLUGIN_DATA is unset under VS Code Copilot, so fall back to
// getClaudeDir() rather than building a path from undefined.
if (isCopilot) stateDir = process.env.COPILOT_PLUGIN_DATA || getClaudeDir();
if (isQoder) stateDir = path.join(os.homedir(), '.qoder');

const MODES_DIR = 'modes';
const legacyPath = path.join(stateDir, STATE_FILE);

// The mode belongs to one session, not to the machine. A single global flag meant
// opening a second window rewrote the first window's level -- and every SessionStart
// rewrote it back to the configured default -- so the statusline badge and the
// per-turn reinforcement both tracked whichever session moved last rather than the
// one you were looking at.
//
// Set by the hooks from the session_id Claude Code puts on every payload. Left null
// when no id arrives, which keeps the old global path and so the old behaviour.
let sessionId = null;

// A session id lands in a filesystem path, so it is checked before it gets there
// rather than trusted for having come from the harness.
function useSession(id) {
  sessionId = (typeof id === 'string' && /^[0-9a-fA-F][0-9a-fA-F-]{7,63}$/.test(id)) ? id : null;
}

// session_id is on every hook payload. transcript_path is named after it, so it is
// a free fallback for any harness that sends one without the other.
function sessionIdFrom(data) {
  if (!data) return null;
  if (typeof data.session_id === 'string' && data.session_id) return data.session_id;
  if (typeof data.transcript_path === 'string' && data.transcript_path) {
    return path.basename(data.transcript_path).replace(/\.jsonl$/i, '');
  }
  return null;
}

function statePath() {
  return sessionId ? path.join(stateDir, MODES_DIR, sessionId, 'ponytail') : legacyPath;
}

// Atomic and symlink-refusing. The flag sits in a user-writable directory, so
// writing through a symlink would turn every mode switch into a clobber of whatever
// it points at; and a statusline reads this file on every render, so a plain
// write leaves a window where it can be read half-written.
function setMode(mode) {
  const target = statePath();
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (fs.lstatSync(target).isSymbolicLink()) return;
  } catch (e) {
    if (e.code !== 'ENOENT') return;
  }
  const tmp = path.join(dir, `.ponytail-active.${process.pid}.tmp`);
  const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  let fd;
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | O_NOFOLLOW, 0o600);
    fs.writeSync(fd, String(mode));
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, target);
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} }
    // The temp name is per-pid and opened with O_TRUNC, so a failed rename leaves
    // at most one stale file that the next write reuses -- but clear it anyway
    // rather than leaving litter in the user's config directory.
    try { fs.unlinkSync(tmp); } catch (e) {}
  }
  // Once this session owns a flag, the global one is stale. Leaving it behind would
  // keep a badge lit for a session that has since turned ponytail off, because a
  // statusline that finds no session flag falls back to exactly that file.
  if (sessionId) { try { fs.unlinkSync(legacyPath); } catch (e) {} }
}

function clearMode() {
  try { fs.unlinkSync(statePath()); } catch (e) {}
  if (sessionId) { try { fs.unlinkSync(legacyPath); } catch (e) {} }
}

// Live mode written by activate/mode-tracker. Absent flag = ponytail off.
//
// No fall back to the global flag when a session flag is missing: that would report
// another session's level as this one's, which is the confusion the session-scoped
// layout exists to end. Missing simply means off, and the caller defaults.
function readMode() {
  try {
    return fs.readFileSync(statePath(), 'utf8').trim() || null;
  } catch (e) {
    return null;
  }
}

// One directory per session accumulates forever otherwise. Swept on session start;
// the current session's own directory is never a candidate, since it was just
// written and so cannot be older than the cutoff.
//
// Only ever our own flag, and the directory only once nothing else is left in it.
// That directory is shared: caveman keeps `caveman` there and fankeel keeps
// `fankeel` and `fankeel.lead`, and a recursive remove took their state with ours.
// Their flags are not ours to tidy, and a plugin that deletes another plugin's
// state while housekeeping is a bug that only ever surfaces as the other plugin
// looking broken.
function pruneSessions(maxAgeMs = 7 * 24 * 60 * 60 * 1000) {
  const root = path.join(stateDir, MODES_DIR);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === sessionId) continue;
    const dir = path.join(root, entry.name);
    try {
      if (fs.statSync(dir).mtimeMs >= cutoff) continue;
      // The directory's age still decides WHETHER to sweep — a directory another
      // plugin is still adding to keeps a fresh mtime, and that is the best
      // evidence available that the session has not been abandoned. What changes
      // is WHAT gets removed.
      fs.rmSync(path.join(dir, 'ponytail'), { force: true });
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch (e) { /* best-effort */ }
  }
}

function writeHookOutput(event, mode, context = '') {
  if (isCopilot) {
    // Copilot reads additionalContext on SessionStart; ignores output elsewhere.
    process.stdout.write(JSON.stringify(
      event === 'SessionStart' && context ? { additionalContext: context } : {}));
    return;
  }
  if (isCodex) {
    const output = { systemMessage: `PONYTAIL:${mode.toUpperCase()}` };
    if (context) {
      output.hookSpecificOutput = {
        hookEventName: event,
        additionalContext: context,
      };
    }
    process.stdout.write(JSON.stringify(output));
    return;
  }
  if (isQoder) {
    // Qoder: hookSpecificOutput JSON, same shape as Codex minus systemMessage.
    // UserPromptSubmit additionalContext is injected into the Agent's conversation.
    const output = {};
    if (context) {
      output.hookSpecificOutput = {
        hookEventName: event,
        additionalContext: context,
      };
    }
    process.stdout.write(JSON.stringify(output));
    return;
  }
  // Native Claude: SessionStart accepts raw stdout, but SubagentStart needs the
  // hookSpecificOutput JSON form or the context is dropped.
  if (event === 'SubagentStart') {
    process.stdout.write(JSON.stringify(
      { hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
    return;
  }
  process.stdout.write(context);
}

module.exports = {
  clearMode,
  isCodex,
  isCopilot,
  isQoder,
  pruneSessions,
  readMode,
  sessionIdFrom,
  setMode,
  useSession,
  writeHookOutput,
};
