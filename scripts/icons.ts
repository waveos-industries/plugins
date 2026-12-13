import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { published } from './lib';

const maxBytes = 200 * 1024;

type Options = {
  plugins: { name: string; owner?: string }[];
  overrides: Record<string, string>;
  types: Record<string, string>;
  refresh: boolean;
};

export function imageExtension(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 4)).toString('hex');
  if (head === '89504e47') return 'png';
  if (head.startsWith('ffd8ff')) return 'jpg';
  if (head === '47494638') return 'gif';
}

export function outOfQuota(response: Response) {
  return (
    response.status === 429 ||
    (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
  );
}

async function accountType(owner: string): Promise<string | undefined> {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/users/${owner}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(30_000),
  });
  if (outOfQuota(response)) throw new Error('GitHub API rate limit: set GITHUB_TOKEN');
  if (response.ok) return ((await response.json()) as { type: string }).type;
  console.warn(`No account type for ${owner}: ${response.status} ${(await response.text()).slice(0, 200)}`);
}

async function download(owner: string): Promise<{ bytes: Uint8Array; extension: string } | undefined> {
  try {
    const response = await fetch(`https://github.com/${owner}.png?size=128`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const extension = imageExtension(bytes);
    if (extension && bytes.length <= maxBytes) return { bytes, extension };
  } catch {
    return;
  }
}

export async function applyIcons(root: string, { plugins, overrides, types, refresh }: Options) {
  const directory = join(root, 'icons/github');
  mkdirSync(directory, { recursive: true });
  const saved = new Map(readdirSync(directory).map(file => [parse(file).name, file]));
  const found: Record<string, string> = {};
  const files = new Map<string, string>();
  const queue = [...new Set(plugins.flatMap(plugin => plugin.owner ?? []))];
  const worker = async () => {
    for (let owner = queue.shift(); owner; owner = queue.shift()) {
      const type = types[owner] || (await accountType(owner));
      if (!type) continue;
      found[owner] = type;
      if (type !== 'Organization') continue;
      const name = owner.toLowerCase();
      let file = saved.get(name);
      const fresh = file && !refresh ? undefined : await download(owner);
      if (fresh) {
        if (file) rmSync(join(directory, file));
        file = `${name}.${fresh.extension}`;
        writeFileSync(join(directory, file), fresh.bytes);
      }
      if (file) files.set(owner, file);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));

  const icons = new Map<string, string>();
  for (const { name, owner } of plugins) {
    const file = owner ? files.get(owner) : undefined;
    const path = Object.hasOwn(overrides, name) ? overrides[name] : file && `icons/github/${file}`;
    if (path) icons.set(name, `${published}/${path}`);
  }
  const used = new Set(files.values());
  for (const file of readdirSync(directory))
    if (!used.has(file)) rmSync(join(directory, file));
  return { icons, types: found };
}
