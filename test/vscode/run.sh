#!/bin/sh
# Debugger in the real VS Code: separate instance with an empty profile, briefly opens a window.
# Run: npm run test:vscode
#   (CODE=/path/to/Electron if VS Code is somewhere else)
# One run at a time, and leave the window alone: some steps need the keyboard focus, which only one window has.
# ONLY='Debug a test' runs only the steps whose name matches.
# LOCALE=de PROFILE=DIR runs it in another language; DIR/user and DIR/ext need the language pack (registered by a first start, so run it twice).
cd "$(dirname "$0")/../.." || exit 1
CODE=${CODE:-$(ls -d /Applications/Visual\ Studio\ Code.app/Contents/MacOS/* | head -1)}
PROFILE=${PROFILE:-$(mktemp -d /tmp/re-vscode.XXXXXX)}
# A copy of the examples, so that runs do not disturb each other; the debug files name the sources with their full path.
WORK=$(mktemp -d /tmp/re-examples.XXXXXX) && WORK=$(cd "$WORK" && pwd -P) || exit 1
trap 'rm -rf "$WORK"' EXIT
cp -Rp examples "$WORK/" || exit 1
for dbg in "$WORK"/examples/*/*/*.dbg; do sed -i.old "s#$PWD/examples/#$WORK/examples/#g" "$dbg"; done
export RETRO_EXAMPLES="$WORK/examples"
unset ELECTRON_RUN_AS_NODE
"$CODE" "$RETRO_EXAMPLES/c64/demo-asm" --extensionDevelopmentPath="$PWD" --extensionTestsPath="$PWD/test/vscode/debugger.cjs" \
  --user-data-dir="$PROFILE/user" --extensions-dir="$PROFILE/ext" --disable-workspace-trust --skip-welcome --skip-release-notes \
  --disable-updates --disable-telemetry --locale "${LOCALE:-en}" > "$PROFILE/log" 2>&1
RC=$?
grep -E "^(ok|FAIL|  [^ ])" "$PROFILE/log"
echo "Exit $RC, log: $PROFILE/log"
exit $RC
