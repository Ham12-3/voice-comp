// For building the Windows zip on a Mac: npm installs only this computer's
// copy of sherpa-onnx's native files, so fetch the Windows x64 copy too
// (same version), without saving it to package.json.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const version = JSON.parse(readFileSync(join(root, 'node_modules/sherpa-onnx-node/package.json'), 'utf8')).version;
const name = 'sherpa-onnx-win-x64';
const dest = join(root, 'node_modules', name);
const tmp = join(root, 'node_modules', '.cache', 'win-natives');
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const file = execFileSync(npm, ['pack', `${name}@${version}`, '--silent'], { cwd: tmp }).toString().trim().split('\n').pop();
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
execFileSync('tar', ['-xzf', join(tmp, file), '-C', dest, '--strip-components=1']);
rmSync(tmp, { recursive: true, force: true });
console.log(`${name}@${version} ready in node_modules`);
