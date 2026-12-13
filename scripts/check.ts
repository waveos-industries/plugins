import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { published } from './lib';

type Entry = {
  name: string;
  category?: string;
  icon?: string;
  source: string;
  digest_sha256?: string;
};

const pinned =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/archive\/[0-9a-f]{40}\.tar\.gz(#path=(?!.*\.\.)[^#]+)?$/;

export function problems(root: string): string[] {
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'));
  const plugins: Entry[] = read('marketplace.json').plugins;
  const exclusions: Record<string, string> = read('exclusions.json');
  const found: string[] = [];
  const names = new Set<string>();
  const used = new Set<string>();
  for (const { name, category, icon, source, digest_sha256 } of plugins) {
    const fail = (message: string) => found.push(`${name}: ${message}`);
    if (names.has(name)) fail('listed twice');
    names.add(name);
    if (!/^[\w-]+$/.test(name)) fail('invalid name');
    if (Object.hasOwn(exclusions, name)) fail('is in exclusions.json');
    if (!category) fail('has no category');
    if (icon && !(icon.startsWith(`${published}/icons/`) && existsSync(join(root, icon.slice(published.length + 1)))))
      fail('icon is not a file of this repository');
    if (!source.startsWith(`${published}/artifacts/`)) {
      if (!pinned.test(source)) fail('source is not pinned to a commit');
      continue;
    }
    const file = source.slice(published.length + 1);
    used.add(file);
    if (!existsSync(join(root, file))) fail(`${file} is missing`);
    else if (
      new Bun.CryptoHasher('sha256').update(readFileSync(join(root, file))).digest('hex') !==
      digest_sha256
    )
      fail(`digest does not match ${file}`);
  }
  for (const name of readdirSync(join(root, 'artifacts')).sort())
    if (!used.has(`artifacts/${name}`)) found.push(`artifacts/${name} is not listed`);
  const { listed } = read('report.json');
  if (listed !== plugins.length)
    found.push(`report.json counts ${listed} plugins, marketplace.json has ${plugins.length}`);
  return found;
}

if (import.meta.main) {
  const found = problems(resolve(import.meta.dir, '..'));
  for (const problem of found) console.error(problem);
  if (found.length) process.exit(1);
  console.log('The catalog is consistent.');
}
