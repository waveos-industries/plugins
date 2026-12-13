import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { problems } from './check';
import { applyIcons, imageExtension, outOfQuota } from './icons';
import { category, codexDetails, delivers, detectLicense, origin, pack, published, transient } from './lib';

const sha = 'a'.repeat(40);
const upstream = { repository: 'anthropics/official', commit: sha };

function temporary(action: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'plugins-test-'));
  try {
    action(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function entries(archive: Uint8Array): Record<string, { mode: number; body: string }> {
  const data = Buffer.from(Bun.gunzipSync(archive));
  const found: Record<string, { mode: number; body: string }> = {};
  const text = (start: number, end: number) =>
    data.toString('utf8', start, end).replace(/\0.*/s, '');
  for (let offset = 0; offset < data.length && data[offset];) {
    const size = parseInt(text(offset + 124, offset + 136), 8);
    const prefix = text(offset + 345, offset + 500);
    const name = text(offset, offset + 100);
    found[prefix ? `${prefix}/${name}` : name] = {
      mode: parseInt(text(offset + 100, offset + 108), 8),
      body: data.toString('utf8', offset + 512, offset + 512 + size),
    };
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

test('reads every source shape of the upstream marketplaces', () => {
  expect(origin('./plugins/tool', upstream)).toEqual({ ...upstream, path: 'plugins/tool' });
  expect(origin({ source: 'url', url: 'https://github.com/acme/tool.git', sha }, upstream)).toEqual(
    {
      repository: 'acme/tool',
      commit: sha,
      path: '',
    }
  );
  expect(
    origin({ source: 'git-subdir', url: 'acme/tool', path: './a/b/', ref: 'main' }, upstream)
  ).toEqual({ repository: 'acme/tool', ref: 'main', path: 'a/b' });
  expect(origin({ source: 'url', url: 'https://gitlab.com/acme/tool' }, upstream)).toBeUndefined();
  expect(origin('../outside', upstream)).toBeUndefined();
});

test('reads local sources and Codex manifests', () => {
  expect(origin({ source: 'local', path: './plugins/x' }, upstream)).toEqual({
    ...upstream,
    path: 'plugins/x',
  });
  expect(origin({ source: 'local', path: '../x' }, upstream)).toBeUndefined();
  expect(
    codexDetails('{"description":"d","interface":{"displayName":"N","shortDescription":"s"}}')
  ).toEqual({ displayName: 'N', description: 'd' });
  expect(codexDetails('{"interface":{"shortDescription":"s"}}')).toEqual({
    displayName: undefined,
    description: 's',
  });
  expect(codexDetails('not json')).toEqual({});
  expect(codexDetails(undefined)).toEqual({});
});

test('recognises only permissive licenses', () => {
  expect(detectLicense('Apache License\nVersion 2.0, January 2004')).toBe('Apache-2.0');
  expect(detectLicense('MIT\n\nPermission is hereby granted, free of charge, to any')).toBe('MIT');
  expect(detectLicense('Redistribution and use in source and binary forms')).toBe('BSD');
  expect(detectLicense('GNU GENERAL PUBLIC LICENSE Version 2')).toBeUndefined();
  expect(
    detectLicense('Commons Clause. Permission is hereby granted, free of charge')
  ).toBeUndefined();
  expect(detectLicense('All rights reserved.')).toBeUndefined();
});

test('packs a folder with inner links, executable files and long paths', () => {
  temporary(directory => {
    const deep = `${'d'.repeat(60)}/${'e'.repeat(60)}`;
    mkdirSync(join(directory, deep), { recursive: true });
    writeFileSync(join(directory, deep, 'file'), 'deep');
    writeFileSync(join(directory, 'run.sh'), 'run', { mode: 0o755 });
    symlinkSync('run.sh', join(directory, 'alias'));
    const found = entries(pack(directory, { LICENSE: 'text' }));
    expect(found['alias']).toEqual({ mode: 0o755, body: 'run' });
    expect(found[`${deep}/file`]?.body).toBe('deep');
    expect(found['LICENSE']?.body).toBe('text');
  });
});

test('refuses links that leave the folder and oversized packages', () => {
  temporary(directory => {
    const plugin = join(directory, 'plugin');
    mkdirSync(plugin);
    writeFileSync(join(directory, 'secret'), 'x');
    symlinkSync('../secret', join(plugin, 'leak'));
    expect(() => pack(plugin, {})).toThrow('link leaves the plugin folder');
    rmSync(join(plugin, 'leak'));
    writeFileSync(join(plugin, 'big'), Buffer.alloc(5 * 1024 * 1024 + 1));
    expect(() => pack(plugin, {})).toThrow('larger than 5 MB');
  });
});

test('keeps only plugins that give WaveOS a skill or a server', () => {
  expect(delivers({ manifest: { skills: [{}], mcp_servers: [] } })).toBe(true);
  expect(delivers({ manifest: { skills: [], mcp_servers: [{}] } })).toBe(true);
  expect(delivers({ manifest: { skills: [], mcp_servers: [] } })).toBe(false);
});

test('reports a catalog that does not match its files', () => {
  const root = mkdtempSync(join(tmpdir(), 'catalog-'));
  mkdirSync(join(root, 'artifacts'));
  writeFileSync(join(root, 'artifacts/good.tar.gz'), 'good');
  writeFileSync(join(root, 'artifacts/orphan.tar.gz'), 'orphan');
  const write = (name: string, value: unknown) =>
    writeFileSync(join(root, name), JSON.stringify(value));
  const entry = (name: string, source: string, digest_sha256?: string) => ({
    name,
    category: 'development',
    source,
    digest_sha256,
  });
  const good = entry(
    'good',
    `${published}/artifacts/good.tar.gz`,
    new Bun.CryptoHasher('sha256').update('good').digest('hex')
  );
  const pinned = entry('pinned', `https://github.com/a/b/archive/${sha}.tar.gz#path=plugins/c`);
  write('exclusions.json', {});
  write('report.json', { listed: 2 });
  write('marketplace.json', { plugins: [good, pinned] });

  expect(problems(root)).toEqual(['artifacts/orphan.tar.gz is not listed']);

  rmSync(join(root, 'artifacts/orphan.tar.gz'));
  write('exclusions.json', { pinned: 'asked by the publisher' });
  write('marketplace.json', {
    plugins: [
      { ...good, digest_sha256: 'b'.repeat(64) },
      { ...pinned, category: '', source: 'https://github.com/a/b/archive/main.tar.gz' },
      good,
    ],
  });

  expect(problems(root)).toEqual([
    'good: digest does not match artifacts/good.tar.gz',
    'pinned: is in exclusions.json',
    'pinned: has no category',
    'pinned: source is not pinned to a commit',
    'good: listed twice',
    'report.json counts 2 plugins, marketplace.json has 3',
  ]);
  rmSync(root, { recursive: true, force: true });
});

test('retries only download failures', () => {
  expect(transient('wave: Failed reading extension archive: error decoding response body')).toBe(true);
  expect(transient('wave: Failed to download extension: connection reset')).toBe(true);
  expect(transient('wave: Extension download returned HTTP 503')).toBe(true);
  expect(transient('wave: Extension download returned HTTP 404')).toBe(false);
  expect(transient('wave: Extension declares too many inputs')).toBe(false);
});

test('accepts only raster images as icons', () => {
  expect(imageExtension(Buffer.from('89504e470d0a', 'hex'))).toBe('png');
  expect(imageExtension(Buffer.from('ffd8ffe0', 'hex'))).toBe('jpg');
  expect(imageExtension(Buffer.from('47494638', 'hex'))).toBe('gif');
  expect(imageExtension(Buffer.from('<svg></svg>'))).toBeUndefined();
});

test('keeps a saved avatar, applies overrides and drops unused files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'icons-'));
  mkdirSync(join(root, 'icons/github'), { recursive: true });
  mkdirSync(join(root, 'icons/custom'), { recursive: true });
  for (const file of ['github/acme.png', 'github/gone.png', 'custom/own.png'])
    writeFileSync(join(root, 'icons', file), 'image');

  const found = await applyIcons(root, {
    plugins: [
      { name: 'tool', owner: 'Acme' },
      { name: 'mine', owner: 'someone' },
      { name: 'other', owner: 'someone' },
      { name: 'plain', owner: 'Acme' },
    ],
    overrides: { mine: 'icons/custom/own.png', plain: '' },
    types: { Acme: 'Organization', someone: 'User' },
    refresh: false,
  });

  expect(Object.fromEntries(found.icons)).toEqual({
    tool: `${published}/icons/github/acme.png`,
    mine: `${published}/icons/custom/own.png`,
  });
  expect(readdirSync(join(root, 'icons/github'))).toEqual(['acme.png']);
  rmSync(root, { recursive: true, force: true });
});

test('looks up only new owners and survives a refused one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lookups-'));
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response('IP allow list', { status: 403 });
  }) as unknown as typeof fetch;
  try {
    const found = await applyIcons(root, {
      plugins: [
        { name: 'known', owner: 'saved' },
        { name: 'new', owner: 'restricted' },
      ],
      overrides: {},
      types: { saved: 'User' },
      refresh: true,
    });

    expect(asked).toEqual(['https://api.github.com/users/restricted']);
    expect(found.types).toEqual({ saved: 'User' });
  } finally {
    globalThis.fetch = real;
    rmSync(root, { recursive: true, force: true });
  }
});

test('stops when the API quota is used up', () => {
  expect(outOfQuota(new Response('', { status: 429 }))).toBe(true);
  expect(
    outOfQuota(new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }))
  ).toBe(true);
  expect(outOfQuota(new Response('', { status: 403 }))).toBe(false);
});

test('maps upstream categories to the ones of the catalog', () => {
  expect(category('Developer Tools')).toBe('development');
  expect(category('Creativity')).toBe('design');
  expect(category('Finance')).toBe('finance');
  expect(category(undefined)).toBeUndefined();
});
