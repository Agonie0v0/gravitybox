import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySha256Sidecar, windowsSourceDigest } from '../../tools/release-integrity.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(commit) || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Windows release metadata requires a full checkout SHA and a valid version');
}

const output = join(root, '成品');
async function asset(name) {
  const { hash } = await verifySha256Sidecar(join(output, name));
  return { name, sha256: hash };
}

const assets = { zip: await asset(`GravityBox-${version}-win-x64.zip`) };
const includeInstaller = process.argv.includes('--installer');
if (includeInstaller) {
  assets.installer = await asset(`GravityBox-${version}-win-x64-setup.exe`);
}
const installerSmokePassed = process.argv.includes('--installer-smoke-passed');
const zipSmokePassed = installerSmokePassed || process.argv.includes('--smoke-passed');
const manifest = {
  schema: 1,
  version,
  commit,
  windowsDigest: await windowsSourceDigest(root),
  smokeTest: {
    executed: zipSmokePassed,
    installerSmokePassed: includeInstaller && installerSmokePassed,
  },
  assets,
};
await writeFile(join(output, 'release-manifest-win.json'), JSON.stringify(manifest, null, 2) + '\n');
