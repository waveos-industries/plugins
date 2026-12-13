# WaveOS plugins

The plugin catalog of [WaveOS](https://github.com/waveos-industries/waveos). Every project gets it as the `waveos-plugins` source in the Marketplace.

The list is generated from the plugin marketplaces of [`anthropics/claude-plugins-official`](https://github.com/anthropics/claude-plugins-official), [`anthropics/knowledge-work-plugins`](https://github.com/anthropics/knowledge-work-plugins) and, third, [`openai/plugins`](https://github.com/openai/plugins). When a name appears in more than one, the first upstream wins. WaveOS reads only this repository; it does not query those marketplaces. This project is not affiliated with Anthropic, OpenAI or any plugin publisher.

`openai/plugins` keeps its marketplace in `.agents/plugins/marketplace.json`, has no license file at its root, and its entries carry no description or display name, so those are read from each plugin's `.codex-plugin/plugin.json`. A plugin of that repository is copied only when its own folder has a permissive license; otherwise it points to the publisher's archive.

## What WaveOS loads

WaveOS loads the **skills**, **commands** and **MCP servers** of a plugin, and asks for its `userConfig` values on install. Commands are offered to the agent like skills; there is no `/` menu. Agents and hooks are not loaded. A plugin with none of the loaded parts is not listed.

A plugin is third-party software that runs under your local account. Review the source and the MCP servers shown in the install dialog before you confirm. Passing the checks below is not a security audit. To report a problem, see [SECURITY.md](SECURITY.md).

## How an entry is built

Each plugin is pinned to one commit and must pass `wave extension preview`.

| Case | Where it is installed from |
| --- | --- |
| Apache-2.0, MIT, BSD or ISC license, up to 5 MB and 2000 files | A copy in `artifacts/`, checked by SHA-256 on install. Internal symbolic links are replaced by their files. |
| Any other license, or a larger plugin | The publisher's GitHub archive at the pinned commit. A plugin in a subfolder is addressed with `#path=folder`. |

Plugins left out, and why, are listed in [`report.json`](report.json).

## Icons

A plugin shows the GitHub avatar of the organization that owns its repository. Plugins that live inside the marketplaces, or that belong to a personal account, have no icon unless `icons.json` sets one. Logos are trademarks of their owners and are used only to identify the publisher.

## Files

| File | Content |
| --- | --- |
| `marketplace.json` | The catalog WaveOS reads. Generated. |
| `artifacts/` | Copied plugins. Generated. |
| `icons/github/` | Avatar of the organization that publishes each plugin. Generated. |
| `icons.json` | Icon overrides, as `"name": "icons/custom/file.png"`, or `""` for none. Edited by hand. |
| `sources.lock.json` | The commit of every upstream and plugin. Generated. |
| `report.json` | Counts and exclusions. Generated. |
| `categories.json` | Categories for plugins whose marketplace declares none. Edited by hand. |
| `exclusions.json` | Plugins kept out on purpose, as `"name": "reason"`. Edited by hand. |
| `upstream/` | Licenses of the marketplaces that have one. |

## Regenerate

Requires Bun 1.4, Git, curl, tar and a built `wave` binary. By default the generator uses `../waveos/target/debug/wave`; set `WAVE_BIN` to use another one.

```sh
# set GITHUB_TOKEN to look up new publishers without hitting the API limit
bun run generate            # rebuild from the commits in sources.lock.json
bun run generate --refresh  # move to the latest upstream commits
bun run test
bun run check              # the committed files agree with each other
```

Do not edit generated files by hand. Read the diff of `marketplace.json` and `report.json` before committing: a failed download removes the plugin from that run.

## Weekly refresh

The [`Refresh catalog`](.github/workflows/refresh.yml) workflow runs every Monday and on demand. It regenerates with `--refresh` and opens a pull request listing what was added and removed. Nothing is published until that pull request is merged.

## Contributing

- A new plugin belongs in one of the upstream marketplaces; it arrives here on the next refresh.
- A missing or wrong category: edit `categories.json` and regenerate.
- A broken entry, or a publisher who wants a plugin removed: [open an issue](https://github.com/waveos-industries/plugins/issues).
- To remove a plugin, add it to `exclusions.json` with the reason, then regenerate. Already installed copies are not affected.

## License

The code and documentation of this repository are under the [MIT License](LICENSE). Plugins keep their own licenses and terms; see [NOTICE](NOTICE).
