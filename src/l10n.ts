// Texts of the user interface. The source text is English and doubles as the key, as with
// vscode.l10n.t; translations are in l10n/bundle.l10n.<language>.json. No dependency on VS Code, so the
// webview, the debug adapter and the MCP server (always English) can share it.

let bundle: Readonly<Record<string, string>> = {};

export function setBundle(translations: Readonly<Record<string, string>> | undefined): void {
  bundle = translations ?? {};
}

/** Pass the text as a literal, test/l10n.cjs collects the keys. {0}, {1} … are replaced by args. */
export function t(message: string, ...args: (string | number)[]): string {
  return (bundle[message] ?? message).replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}
