#!/usr/bin/env bash
# CLAUDE_CONFIG_DIR overrides ~/.claude, matching where the hooks write the flag (issue #34)
cfg="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

# The hooks scope the flag to one session, so this has to know which session it is
# rendering for, or every window would show whichever one switched mode last.
# Claude Code hands the statusline payload on stdin; session_id comes out with a
# regex rather than a JSON parser, to keep this script dependency-free.
# Only when stdin is a pipe. Reading an interactive terminal would block forever,
# which is how someone running this by hand to check it works would find out.
sid=""
if [ ! -t 0 ]; then
  sid=$(cat 2>/dev/null | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F-]\{8,64\}\)".*/\1/p' | head -n1)
fi

# The global flag is the fallback, not the default: it is what a not-yet-upgraded
# install still has, and setMode deletes it as soon as a session flag is written.
flag="$cfg/.ponytail-active"
[ -n "$sid" ] && [ -f "$cfg/modes/$sid/ponytail" ] && flag="$cfg/modes/$sid/ponytail"
[ -f "$flag" ] || exit 0

mode=$(head -n1 "$flag" | tr -d '[:space:]')

# ultra is the high-intensity mode; flag it amber so it stands out from the
# default green at a glance. The level is still in the text, so color is a
# redundant cue, not the only one.
color=108
[ "$mode" = "ultra" ] && color=173

if [ -z "$mode" ] || [ "$mode" = "full" ]; then
    printf '\033[38;5;%sm[PONYTAIL]\033[0m' "$color"
else
    printf '\033[38;5;%sm[PONYTAIL:%s]\033[0m' "$color" "$(printf '%s' "$mode" | tr '[:lower:]' '[:upper:]')"
fi
