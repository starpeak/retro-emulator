#!/bin/sh
# Debugger in the real VS Code: separate instance with an empty profile, briefly opens a window.
# Run: npm run test:vscode
#   (CODE=/path/to/Electron if VS Code is somewhere else)
# LOCALE=de PROFILE=DIR runs it in another language; DIR/user and DIR/ext need the language pack (registered by a first start, so run it twice).
cd "$(dirname "$0")/../.." || exit 1
CODE=${CODE:-$(ls -d /Applications/Visual\ Studio\ Code.app/Contents/MacOS/* | head -1)}
PROFILE=${PROFILE:-$(mktemp -d /tmp/re-vscode.XXXXXX)}
unset ELECTRON_RUN_AS_NODE
"$CODE" "$PWD/examples/c64/demo-asm" --extensionDevelopmentPath="$PWD" --extensionTestsPath="$PWD/test/vscode/debugger.cjs" \
  --user-data-dir="$PROFILE/user" --extensions-dir="$PROFILE/ext" --disable-workspace-trust --skip-welcome --skip-release-notes \
  --disable-updates --disable-telemetry --locale "${LOCALE:-en}" > "$PROFILE/log" 2>&1
RC=$?
grep -E "^(ok|FAIL|  [^ ])" "$PROFILE/log"
echo "Exit $RC, log: $PROFILE/log"
exit $RC
