import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { applyIcons } from "./icons";
import { type Source, TooLarge, category, codexDetails, delivers, detectLicense, origin, pack, published, transient } from "./lib";

const claudeMarketplace = ".claude-plugin/marketplace.json";
const codexUpstream = "openai/plugins";
const sources = [
  { repository: "anthropics/claude-plugins-official", marketplace: claudeMarketplace },
  { repository: "anthropics/knowledge-work-plugins", marketplace: claudeMarketplace },
  { repository: codexUpstream, marketplace: ".agents/plugins/marketplace.json" },
];
const upstreams = sources.map(({ repository }) => repository);
const root = resolve(import.meta.dir, "..");
const cache = join(root, ".cache");
const wave = process.env.WAVE_BIN ?? resolve(root, "../waveos/target/debug/wave");
const refresh = process.argv.includes("--refresh");
const lockFile = join(root, "sources.lock.json");
const exclusions: Record<string, string> = JSON.parse(readFileSync(join(root, "exclusions.json"), "utf8"));
const categories: Record<string, string> = JSON.parse(readFileSync(join(root, "categories.json"), "utf8"));

type Plugin = {
  name: string;
  displayName?: string;
  description?: string;
  category?: string;
  source: string | Source;
};
type Listed = {
  name: string;
  displayName?: string;
  description?: string;
  category?: string;
  license?: string;
  icon?: string;
  source: string;
  digest_sha256?: string;
};
type Lock = {
  upstream: Record<string, string>;
  plugins: Record<string, string>;
  owners?: Record<string, string>;
};

const previous: Lock =
  !refresh && existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : { upstream: {}, plugins: {} };
const lock: Lock = { upstream: {}, plugins: {} };
const owners = new Map<string, string>();
const overrides: Record<string, string> = JSON.parse(readFileSync(join(root, "icons.json"), "utf8"));

async function run(command: string[], cwd = root) {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe", timeout: 300_000 });
  const [output, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, output, error: error.trim() };
}

async function resolveCommit(repository: string, ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const result = await run(["git", "ls-remote", `https://github.com/${repository}`, ref]);
  const commit = result.output.split(/\s/)[0];
  if (result.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("version not found");
  return commit;
}

const trees = new Map<string, Promise<string>>();

function tree(repository: string, commit: string): Promise<string> {
  const key = `${repository.replace("/", "__")}__${commit}`;
  const known = trees.get(key);
  if (known) return known;
  const pending = (async () => {
    const target = join(cache, "trees", key);
    if (existsSync(target)) return target;
    const archive = join(cache, `${key}.tar.gz`);
    const download = await run([
      "curl",
      "-fsSL",
      "--retry",
      "3",
      "--max-filesize",
      "157286400",
      "-o",
      archive,
      `https://github.com/${repository}/archive/${commit}.tar.gz`,
    ]);
    if (download.code !== 0) throw new Error("download failed");
    const partial = mkdtempSync(join(cache, "partial-"));
    const extract = await run(["tar", "-xzf", archive, "-C", partial, "--strip-components=1"]);
    rmSync(archive, { force: true });
    if (extract.code !== 0) throw new Error("extraction failed");
    renameSync(partial, target);
    return target;
  })();
  trees.set(key, pending);
  return pending;
}

function read(directory: string, names: string[], within: string): string | undefined {
  for (const name of names) {
    const path = join(directory, name);
    if (!existsSync(path) || !realpathSync(path).startsWith(within + sep)) continue;
    if (statSync(path).isFile()) return readFileSync(path, "utf8");
  }
}

const licenseNames = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "LICENCE.md", "license", "COPYING"];

async function candidate(
  plugin: Plugin,
  upstream: { repository: string; commit: string },
): Promise<{ listed: Listed; archive?: Uint8Array }> {
  const from = origin(plugin.source, upstream);
  if (!from) throw new Error("source is not on GitHub or leaves its repository");
  const commit = from.commit ?? previous.plugins[plugin.name] ?? (await resolveCommit(from.repository, from.ref!));
  lock.plugins[plugin.name] = commit;
  if (!upstreams.includes(from.repository)) owners.set(plugin.name, from.repository.split("/")[0]);
  const repository = realpathSync(await tree(from.repository, commit));
  const directory = join(repository, from.path);
  if (!existsSync(directory)) throw new Error("plugin folder not found");
  const real = realpathSync(directory);
  if (real !== repository && !real.startsWith(repository + sep)) throw new Error("link leaves the plugin folder");
  const text = read(real, licenseNames, repository) ?? read(repository, licenseNames, repository);
  const license = text ? detectLicense(text) : undefined;
  const codex =
    upstream.repository === codexUpstream
      ? codexDetails(read(join(real, ".codex-plugin"), ["plugin.json"], repository))
      : {};
  const details = {
    name: plugin.name,
    displayName: plugin.displayName ?? codex.displayName,
    description: plugin.description ?? codex.description,
    category: category(plugin.category) ?? categories[plugin.name],
    license,
    icon: undefined as string | undefined,
  };
  const pointer = {
    listed: {
      ...details,
      source: `https://github.com/${from.repository}/archive/${commit}.tar.gz${from.path ? `#path=${from.path}` : ""}`,
    },
  };
  if (!license) return pointer;
  const notice = read(repository, ["NOTICE", "NOTICE.md", "NOTICE.txt"], repository);
  try {
    const archive = pack(real, { LICENSE: text!, ...(notice ? { NOTICE: notice } : {}) });
    const file = `${plugin.name}-${commit.slice(0, 7)}.tar.gz`;
    return {
      archive,
      listed: {
        ...details,
        source: `${published}/artifacts/${file}`,
        digest_sha256: new Bun.CryptoHasher("sha256").update(archive).digest("hex"),
      },
    };
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    return pointer;
  }
}

async function preview(listed: Listed, archive: Uint8Array | undefined, project: string) {
  let source = listed.source;
  if (archive) {
    source = join(cache, "staging", listed.source.split("/").pop()!);
    writeFileSync(source, archive);
  }
  let result = await run([wave, "extension", "preview", source], project);
  for (let attempt = 1; attempt < 3 && result.code !== 0 && transient(result.error); attempt++)
    result = await run([wave, "extension", "preview", source], project);
  if (result.code !== 0) {
    const reason = result.error.split("\n")[0].replaceAll(realpathSync(project), ".");
    throw new Error(`refused by WaveOS: ${reason.slice(0, 160)}`);
  }
  if (!delivers(JSON.parse(result.output))) throw new Error("delivers nothing on WaveOS");
}

async function main(): Promise<void> {
  rmSync(join(cache, "staging"), { recursive: true, force: true });
  for (const name of ["trees", "staging"]) mkdirSync(join(cache, name), { recursive: true });
  const project = mkdtempSync(join(tmpdir(), "waveos-plugins-"));
  const listed = new Map<string, { listed: Listed; archive?: Uint8Array }>();
  const excluded: { name: string; reason: string }[] = [];
  try {
    for (const command of [
      ["git", "init", "-q"],
      [wave, "init"],
    ])
      if ((await run(command, project)).code !== 0) throw new Error(`Failed: ${command.join(" ")}`);
    const queue: [Plugin, { repository: string; commit: string }][] = [];
    const seen = new Set<string>();
    for (const { repository, marketplace: location } of sources) {
      const commit = previous.upstream[repository] ?? (await resolveCommit(repository, "HEAD"));
      lock.upstream[repository] = commit;
      const directory = realpathSync(await tree(repository, commit));
      const marketplace = JSON.parse(readFileSync(join(directory, location), "utf8"));
      const notices = join(root, "upstream", repository.split("/")[1]);
      if (existsSync(join(directory, "LICENSE"))) {
        mkdirSync(notices, { recursive: true });
        writeFileSync(join(notices, "LICENSE"), readFileSync(join(directory, "LICENSE")));
      }
      for (const plugin of marketplace.plugins as Plugin[]) {
        if (seen.has(plugin.name)) continue;
        seen.add(plugin.name);
        if (Object.hasOwn(exclusions, plugin.name))
          excluded.push({ name: plugin.name, reason: `excluded: ${exclusions[plugin.name]}` });
        else if (/^[\w-]+$/.test(plugin.name)) queue.push([plugin, { repository, commit }]);
        else excluded.push({ name: plugin.name, reason: "invalid name" });
      }
    }
    const total = queue.length;
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [plugin, upstream] = next;
        try {
          const found = await candidate(plugin, upstream);
          await preview(found.listed, found.archive, project);
          listed.set(plugin.name, found);
        } catch (error) {
          excluded.push({ name: plugin.name, reason: (error as Error).message });
        }
        const done = listed.size + excluded.length;
        if (done % 50 === 0) console.log(`${done}/${total}`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const artifacts = join(root, "artifacts");
  rmSync(artifacts, { recursive: true, force: true });
  mkdirSync(artifacts);
  for (const { listed: entry, archive } of listed.values())
    if (archive) writeFileSync(join(artifacts, entry.source.split("/").pop()!), archive);
  const plugins = [...listed.values()].map((found) => found.listed).sort(byName);
  const known: Lock = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, "utf8")) : lock;
  const found = await applyIcons(root, {
    plugins: plugins.map(({ name }) => ({ name, owner: owners.get(name) })),
    overrides,
    types: known.owners ?? {},
    refresh,
  });
  for (const plugin of plugins) plugin.icon = found.icons.get(plugin.name);
  const write = (name: string, value: unknown) =>
    writeFileSync(join(root, name), `${JSON.stringify(value, null, 2)}\n`);
  write("marketplace.json", { name: "waveos-plugins", plugins });
  write("sources.lock.json", {
    upstream: lock.upstream,
    plugins: Object.fromEntries(Object.entries(lock.plugins).sort()),
    owners: Object.fromEntries(Object.entries(found.types).sort()),
  });
  write("report.json", {
    listed: plugins.length,
    copied: readdirSync(artifacts).length,
    excluded: excluded.sort(byName),
  });
  console.log(
    `${plugins.length} listed, ${readdirSync(artifacts).length} copied, ${excluded.length} excluded, ${found.icons.size} with an icon`,
  );
}

await main();
