import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

export const published = 'https://raw.githubusercontent.com/waveos-industries/plugins/main';
const maxBytes = 5 * 1024 * 1024;
const maxFiles = 2000;

export type Source = {
  source: string;
  url?: string;
  repo?: string;
  path?: string;
  ref?: string;
  sha?: string;
};
export type Origin = { repository: string; commit?: string; ref?: string; path: string };
export class TooLarge extends Error {}

function folder(path: string): string | undefined {
  const parts = path.split('/').filter(part => part && part !== '.');
  return path.startsWith('/') || parts.includes('..') ? undefined : parts.join('/');
}

export function origin(
  source: string | Source,
  upstream: { repository: string; commit: string }
): Origin | undefined {
  if (typeof source === 'string') {
    const path = folder(source);
    return path === undefined ? undefined : { ...upstream, path };
  }
  if (source.source === 'local') {
    const path = folder(source.path ?? '');
    return path === undefined ? undefined : { ...upstream, path };
  }
  if (!['url', 'github', 'git-subdir'].includes(source.source)) return;
  const match = (source.url ?? source.repo ?? '').match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/
  );
  const path = folder(source.path ?? '');
  if (!match || path === undefined) return;
  const pin = /^[0-9a-f]{40}$/.test(source.sha ?? '')
    ? { commit: source.sha }
    : { ref: source.ref ?? 'HEAD' };
  return { repository: `${match[1]}/${match[2]}`, ...pin, path };
}

const categoryNames: Record<string, string> = {
  'business & operations': 'productivity',
  communication: 'productivity',
  creativity: 'design',
  'data & analytics': 'database',
  'developer tools': 'development',
  'education & research': 'learning',
  'scientific research': 'learning',
};

export function category(name: string | undefined) {
  const lower = name?.toLowerCase();
  return lower && (categoryNames[lower] ?? lower);
}

export function codexDetails(text: string | undefined): { displayName?: string; description?: string } {
  try {
    const manifest = JSON.parse(text ?? '');
    const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
    return {
      displayName: pick(manifest.interface?.displayName),
      description: pick(manifest.description) ?? pick(manifest.interface?.shortDescription),
    };
  } catch {
    return {};
  }
}

export function delivers(preview: { manifest: { skills: unknown[]; mcp_servers: unknown[] } }) {
  return preview.manifest.skills.length > 0 || preview.manifest.mcp_servers.length > 0;
}

export function transient(error: string) {
  return /Failed to download|Failed reading extension archive|returned HTTP (429|5\d\d)/.test(error);
}

export function detectLicense(text: string): string | undefined {
  const words = text.toLowerCase().replace(/\s+/g, ' ');
  if (/commons clause|business source license|non-?commercial/.test(words)) return;
  if (words.includes('apache license') && words.includes('version 2.0')) return 'Apache-2.0';
  if (words.includes('permission is hereby granted, free of charge')) return 'MIT';
  if (words.includes('redistribution and use in source and binary forms')) return 'BSD';
  if (words.includes('permission to use, copy, modify, and/or distribute')) return 'ISC';
}

type File = { name: string; data: Buffer; mode: number };

function collect(directory: string): File[] {
  const root = realpathSync(directory);
  const files: File[] = [];
  let bytes = 0;
  const walk = (path: string, prefix: string, parents: string[]) => {
    for (const entry of readdirSync(path).sort()) {
      if (entry === '.git' || entry === '.DS_Store') continue;
      let target = join(path, entry);
      if (lstatSync(target).isSymbolicLink()) {
        target = realpathSync(target);
        if (!target.startsWith(root + sep)) throw new Error('link leaves the plugin folder');
      }
      const status = statSync(target);
      const name = prefix + entry;
      if (status.isDirectory()) {
        if (parents.includes(target)) throw new Error('link loop');
        walk(target, `${name}/`, [...parents, target]);
      } else if (status.isFile()) {
        bytes += status.size;
        if (bytes > maxBytes) throw new TooLarge('larger than 5 MB');
        if (files.length >= maxFiles) throw new TooLarge('more than 2000 files');
        files.push({ name, data: readFileSync(target), mode: status.mode & 0o111 ? 0o755 : 0o644 });
      }
    }
  };
  walk(root, '', [root]);
  return files;
}

function split(name: string): [string, string] {
  if (Buffer.byteLength(name) <= 100) return [name, ''];
  for (let at = name.indexOf('/'); at > 0; at = name.indexOf('/', at + 1)) {
    const prefix = name.slice(0, at);
    const rest = name.slice(at + 1);
    if (Buffer.byteLength(rest) <= 100 && Buffer.byteLength(prefix) <= 155) return [rest, prefix];
  }
  throw new Error('path too long for the archive');
}

function header(file: File): Buffer {
  const block = Buffer.alloc(512);
  const octal = (value: number, offset: number, width: number) =>
    block.write(`${value.toString(8).padStart(width - 1, '0')}\0`, offset);
  const [name, prefix] = split(file.name);
  block.write(name, 0);
  octal(file.mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(file.data.length, 124, 12);
  octal(0, 136, 12);
  block.fill(' ', 148, 156);
  block.write('0', 156);
  block.write('ustar\x0000', 257);
  block.write(prefix, 345);
  const checksum = block.reduce((sum, byte) => sum + byte, 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

export function pack(directory: string, extra: Record<string, string>): Uint8Array {
  const files = collect(directory);
  for (const [name, text] of Object.entries(extra))
    if (!files.some(file => file.name === name))
      files.push({ name, data: Buffer.from(text), mode: 0o644 });
  const blocks = files.flatMap(file => [
    header(file),
    file.data,
    Buffer.alloc((512 - (file.data.length % 512)) % 512),
  ]);
  const archive = Bun.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
  archive[9] = 255;
  return archive;
}
