#!/usr/bin/env bash
# Renders a template: every ${NAME} is replaced by the environment variable NAME.
# Usage: aggkit/render.sh [--profile FILE]... TEMPLATE OUTPUT
# ${NAME:-DEFAULT} uses DEFAULT when NAME is unset or empty (a variable with no default must be set).
# DEFAULT may be one other variable, ${NAME:-${OTHER}}: then OTHER's value is the default, and OTHER must be set only when NAME is not.
# --profile FILE: NAME=VALUE lines (whole-line # comments allowed) that fill in a variable the
# environment does not set; the environment always wins, then the first --profile that sets it
# (give --profile more than once: for example a committed profile of public values, then a
# git-ignored one with the addresses). A profile value that starts with
# "[after attach" stands for a value that exists only once Polygon has attached the chain: it
# counts as not set, so the render stops and names it.
# A template line that starts with `#%if COND% ` or `#%unless COND% ` is kept (the marker removed) only when COND holds (`if`) or does not
# (`unless`), and is dropped whole otherwise: a dropped line is never scanned, so the variables it names need not be set. Any other line that
# starts with `#%` stops the render. COND is one or more conditions joined by commas, all of which must hold: `NAME=VALUE` (the variable NAME,
# from the environment or a profile, with unset reading as empty, equals VALUE) or `NAME!=VALUE` (it does not). VALUE may list alternatives
# with a bar, `NAME=off|committee` (equal to either) and `NAME!=off|committee` (equal to neither); an empty VALUE or alternative is the unset value.
# A variable that is unset or empty stops the render and is named on stderr (its value never is).
# The output is written 0600 and belongs outside git: put it under a run/ directory (git-ignored).
set -euo pipefail

profiles=()
while [ "${1:-}" = "--profile" ]; do
  [ "$#" -ge 2 ] || { echo "usage: render.sh [--profile FILE]... TEMPLATE OUTPUT" >&2; exit 2; }
  profiles+=("$2")
  shift 2
done
if [ "$#" -ne 2 ]; then
  echo "usage: render.sh [--profile FILE]... TEMPLATE OUTPUT" >&2
  exit 2
fi
template=$1
output=$2
[ -f "$template" ] || { echo "render: no such template: $template" >&2; exit 2; }

for profile in ${profiles[@]+"${profiles[@]}"}; do
  [ -f "$profile" ] || { echo "render: no such profile: $profile" >&2; exit 2; }
  while IFS= read -r line || [ -n "$line" ]; do
    trimmed=${line#"${line%%[![:space:]]*}"}
    case "$trimmed" in ''|'#'*) continue ;; esac
    key=${line%%=*}
    value=${line#*=}
    case "$line" in *=*) ;; *) echo "render: profile line is not NAME=VALUE: $key" >&2; exit 2 ;; esac
    [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "render: bad variable name in the profile: $key" >&2; exit 2; }
    # The environment wins over a profile, and an earlier profile over a later one.
    if [ -z "${!key:-}" ]; then export "$key=$value"; fi
  done < "$profile"
done

umask 077
mkdir -p "$(dirname "$output")"
tmp=$(mktemp "$output.XXXXXX")
trap 'rm -f "$tmp"' EXIT

# awk reads the values from its environment, so a value is never parsed as code or as a pattern.
awk '
  {
    if ($0 ~ /^#%/) {
      cond = "[A-Z][A-Z0-9_]*!?=[^%, ]*"
      if ($0 !~ ("^#%(if|unless) " cond "(," cond ")*% ")) { print "render: bad directive line: " substr($0, 1, 40) > "/dev/stderr"; bad = 1; next }
      end = index($0, "% ")
      split(substr($0, 3, end - 3), parts, " ")
      ncond = split(parts[2], conds, ",")
      holds = 1
      for (ci = 1; ci <= ncond; ci++) {
        c = conds[ci]
        neg = (index(c, "!=") > 0)
        eq = index(c, "=")
        dname = substr(c, 1, eq - 1 - neg); dwant = substr(c, eq + 1)
        dcur = (dname in ENVIRON) ? ENVIRON[dname] : ""
        nalt = split(dwant, alts, "|")
        if (nalt == 0) { alts[1] = ""; nalt = 1 }
        hit = 0
        for (ai = 1; ai <= nalt; ai++) if (dcur == alts[ai]) hit = 1
        if (neg ? hit : !hit) holds = 0
      }
      keep = (parts[1] == "if") ? holds : !holds
      if (!keep) next
      $0 = substr($0, end + 2)
    }
    line = $0; out = ""
    while (match(line, /\$\{[A-Z][A-Z0-9_]*(:-[^}]*)?\}/)) {
      token = substr(line, RSTART + 2, RLENGTH - 3)
      name = token; def = ""; hasdef = 0
      if (index(token, ":-") > 0) { name = substr(token, 1, index(token, ":-") - 1); def = substr(token, index(token, ":-") + 2); hasdef = 1 }
      val = (name in ENVIRON) ? ENVIRON[name] : ""
      rest = substr(line, RSTART + RLENGTH)
      # A default that is a variable, ${NAME:-${OTHER}}: the match above stopped at the first "}", so def is "${OTHER" and the next "}" is the outer one.
      ref = ""
      if (hasdef && def ~ /^\$\{[A-Z][A-Z0-9_]*$/ && substr(rest, 1, 1) == "}") { ref = substr(def, 3); rest = substr(rest, 2) }
      if (val ~ /^\[after attach/) { later[name] = 1; val = "" }
      else if (val == "") {
        if (ref != "") {
          val = (ref in ENVIRON) ? ENVIRON[ref] : ""
          if (val ~ /^\[after attach/) { later[ref] = 1; val = "" }
          else if (val == "") missing[ref] = 1
        } else if (hasdef) { val = def } else { missing[name] = 1 }
      }
      out = out substr(line, 1, RSTART - 1) val
      line = rest
    }
    print out line
  }
  END {
    for (n in missing) { print "render: variable not set: " n > "/dev/stderr"; bad = 1 }
    for (n in later) { print "render: variable is known only after attach: " n > "/dev/stderr"; bad = 1 }
    exit bad
  }
' "$template" > "$tmp"

mv "$tmp" "$output"
trap - EXIT
