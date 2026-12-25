// The webview loads VS Code's icon font from out/webview; node_modules is not part of the package.
import { copyFileSync } from 'node:fs';
for (const f of ['codicon.css', 'codicon.ttf']) copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `out/webview/${f}`);
