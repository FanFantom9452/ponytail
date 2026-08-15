# CLAUDE_CONFIG_DIR overrides ~/.claude, matching where the hooks write the flag (issue #34)
$ClaudeDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME ".claude" }

# The hooks scope the flag to one session, so this has to know which session it is
# rendering for, or every window would show whichever one switched mode last.
# Claude Code hands the statusline payload on stdin; session_id comes out with a
# regex rather than ConvertFrom-Json, which keeps this a two-line addition.
# Only when stdin is a pipe. Reading an interactive terminal would block forever,
# which is how someone running this by hand to check it works would find out.
$Payload = ""
if ([Console]::IsInputRedirected) {
    try { $Payload = [Console]::In.ReadToEnd() } catch { }
}

# The global flag is the fallback, not the default: it is what a not-yet-upgraded
# install still has, and setMode deletes it as soon as a session flag is written.
$Flag = Join-Path $ClaudeDir ".ponytail-active"
if ($Payload -match '"session_id"\s*:\s*"([0-9a-fA-F-]{8,64})"') {
    $Scoped = Join-Path (Join-Path (Join-Path $ClaudeDir "modes") $Matches[1]) "ponytail"
    if (Test-Path $Scoped) { $Flag = $Scoped }
}
if (-not (Test-Path $Flag)) {
    exit 0
}

$Mode = ""
try {
    $Mode = (Get-Content $Flag -ErrorAction Stop | Select-Object -First 1).Trim()
} catch {
    exit 0
}

$Esc = [char]27
# ultra is the high-intensity mode; flag it amber so it stands out from the
# default green. The level is still in the text, so color is a redundant cue.
$Color = if ($Mode -eq "ultra") { "173" } else { "108" }
if ([string]::IsNullOrEmpty($Mode) -or $Mode -eq "full") {
    [Console]::Write("${Esc}[38;5;${Color}m[PONYTAIL]${Esc}[0m")
} else {
    $Suffix = $Mode.ToUpperInvariant()
    [Console]::Write("${Esc}[38;5;${Color}m[PONYTAIL:$Suffix]${Esc}[0m")
}
