// In front of sjasmplus.js: the assembler is built for POSIX, so on Windows it sees C:\x as /C:/x and \\server\share as /UNC:/server/share. Everything for the system is turned back here.
if (process.platform === 'win32') {
  const load = require;
  const real = load('node:fs');
  const directory = process.cwd();
  const top = load('node:path').win32.parse(directory).root;
  const inside = (path) => path.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/').replace(/^\/\/(?=[^/?.])/, '/UNC:/');
  // The last drive counts: a source can name C:/x itself, which then is appended to the current folder. No name of a file has a colon.
  const outside = (path) => {
    if (typeof path !== 'string') return path; // a number: an open file
    const name = path.replace(/\\/g, '/');
    const drive = /^(?:.*\/)?([A-Za-z]:)(\/.*)?$/.exec(name);
    if (drive) return drive[1] + (drive[2] || '/');
    const share = /^(?:.*\/)?UNC:(?:\/+([^/]+)(?:\/+([^/]+)(.*))?)?$/.exec(name);
    // The server alone is no folder, but the assembler looks at every part of a path: any folder will do.
    if (share) return share[2] ? `//${share[1]}/${share[2]}${share[3] || '/'}` : top;
    return path.startsWith('/') ? path : `${directory}/${path}`;
  };
  const fs = Object.create(real);
  for (const name of ['accessSync', 'chmodSync', 'lstatSync', 'lutimesSync', 'mkdirSync', 'openSync', 'readdirSync', 'readFileSync', 'rmdirSync', 'statSync', 'statfsSync', 'truncateSync', 'unlinkSync', 'utimesSync', 'writeFileSync']) {
    fs[name] = (path, ...rest) => real[name](outside(path), ...rest);
  }
  fs.renameSync = (from, to) => real.renameSync(outside(from), outside(to));
  fs.realpathSync = (path) => inside(real.realpathSync(outside(path)));
  // Windows has several errors for what is no link, but only EINVAL lets the assembler go on.
  fs.readlinkSync = (path) => {
    if (!real.lstatSync(outside(path)).isSymbolicLink()) throw Object.assign(new Error('EINVAL: no link'), { code: 'EINVAL' });
    return inside(real.readlinkSync(outside(path)).replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, ''));
  };
  require = (name) => (name === 'node:fs' ? fs : name === 'node:path' ? load(name).posix : load(name));
  process.cwd = () => inside(directory);
  // Files and options such as --sld=C:\x
  process.argv = process.argv.map((arg, i) => (i < 2 ? arg : arg.replace(/^(--\w+=)?([A-Za-z]:[\\/].*|\\\\[^\\].*)$/, (_, option = '', path) => option + inside(path))));
}
