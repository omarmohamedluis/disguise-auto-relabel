# Auto Relabel

Preview and rename layers in Disguise Designer **r30.7 and later**. Each layer type has its own template. For example, a video playing `Intro.mov` on `Main LED` at normal speed becomes `Intro | Main LED | 1`.

## Install

Create `Plugins/auto-relabel/` in your Designer project and copy the contents of this repository into it.

## Name layers

**Follow Designer** tracks the active timeline. Selecting a different track pins the plugin to it. Turn **Follow Designer** back on to resume following. Opening the track or layer type menu refreshes the list and layers.

Choose a type above **Name template** and check **Would become** before applying changes. Each tab counts layers of that type. Click a suggested token or use **Insert token** at the cursor. The first button inserts ` | ` with a space on each side.

| Type | Default template | More tokens |
| --- | --- | --- |
| Video | `{video} \| {mapping} \| {speed}` | `{brightness:1}`, `{blendMode}` |
| Audio | `{track} \| {output} \| {volume}` | `{balance}`, `{mode}` |
| Web | `{bookmark} \| {mapping} \| {Command}` | `{width}`, `{height}` |
| Bitmap | `{bitmap} \| {mapping} \| {size}` | `{rotation}`, `{brightness}` |

Defaults use the first three suggested tokens. Designer determines which fields are readable. Types with fewer than three fields also use `{module}`, the layer type. **Develop** shows types absent from the track so you can prepare their templates. It resets when the plugin reopens.

Use `:1` for one decimal place and **Strip extension** to hide file extensions. Empty values drop their preceding separator. If all values are empty, **No template value** appears and the name stays unchanged.

## Choose what gets renamed

| Control | Effect on the selected track |
| --- | --- |
| **Auto-rename** | Follows changes to clips, mappings and template fields for layers that were **up to date**. |
| **Rename** | Applies the preview to one layer marked **pending update**. |
| **Relabel type** | Applies the selected type's template to all layers of that type. |
| **Relabel all** | Applies each layer's own template across all types. |
| **Ignore** | Protects a layer from automatic and batch renames, even when it is up to date. |

**Both batch buttons overwrite custom names and skip ignored layers**, even with Auto-rename off. Open the **Ignored** tab to review protected layers. **Unignore** removes protection without changing the name.

Auto-rename waits 600 ms after a template or extension edit. Only layers that matched when editing began follow the change. A manual rename during that delay takes priority.

## Moving a project

**Templates and ignored layers stay in the browser when you copy a project.** Check the previews and restore name protection on the destination machine before running a batch.

Auto-rename, template overrides and extension preferences share browser storage across projects on the same origin. Ignored layer IDs are scoped to the Director and project path. A renamed layer stays protected. A duplicate starts unprotected.

[Project storage proposal](database.MD) covers the planned move to JSON files. The current plugin still uses `localStorage`.

## Troubleshooting

Open **Log** for the last 200 events, including the Designer version, connection status, settings changes and batch results. **Unconfirmed** means the plugin could not verify the new name.

Filter the browser console by `[AUTO-RELABEL]`. Enable **Verbose** for token insertions, layer additions and removals, and individual confirmations in batches of more than five layers. Typing and continuous field edits are grouped after 400 ms. Identical warnings and errors are limited to one every 15 seconds.

## Development

Run the tests from the repository root with Node.js 24 and Python 2.7 or 3. They simulate Designer.

```sh
node --test tests/*.test.mjs
python -B tests/test_scripts.py
```

For browser testing, serve the repository over HTTP and append `?director=HOST:PORT` to the URL. The browser connects to a real Designer session and can rename layers.

<details>
<summary>Designer versions and adapters</summary>

[Designer project status](https://developer.disguise.one/api/session/status/#get-project) selects a profile from [scripts/versions.json](scripts/versions.json). The plugin retries when no project is open. It stops before registering Python if a script is missing, the release is too old or the version fails to match exactly one profile.

| Designer release | Script folder | Field reader | Single **Rename** |
| --- | --- | --- | --- |
| r30.7–r31.x | [r30.7-31.x](scripts/r30.7-31.x/) | `evalResource` or `eval` | Python |
| r32.0–r32.2 | [r32.0+](scripts/r32.0+/) | `getSequencedValue` | Python |
| r32.3 and later | [r32.0+](scripts/r32.0+/) | `getSequencedValue` | Live Update with Python fallback |

[Live Update](https://developer.disguise.one/api/session/liveupdate/) watches layer values and the active track. If the GUI subscription is unavailable, the plugin checks the active track every two seconds while following. Automatic and batch renames use the [Python API](https://developer.disguise.one/python-api/execution-api/) to check the previous name and, when following Designer, the active track before writing.

- [index.html](index.html) loads the [styles](web/static/css/style.css) and [JavaScript entry point](web/static/js/app.js). [designer.js](web/static/js/designer.js) combines the shared Python scripts with the selected adapter and reader.
- Add a profile only when the API changes. Match the previous profile's exclusive `until` to the new profile's inclusive `from`. Leave the last profile open-ended. Hotfixes share the same profile.
- Adapters provide `_current_track()` and `_module_type(layer)`. The reader is a Python `lambda f, t` shared by snapshots and subscriptions. Keep scripts ASCII and Python 2.7 compatible. If only string writes change, reuse the folder and adjust `liveRename`.
- Check the displayed version, clips, mappings, manual edits and Undo in a test project for each new profile.

</details>

<details>
<summary>VS Code and Todo+</summary>

The [Todo+ palette](config.json) highlights `@bug` in pink, `@me` in blue and `@you` in mint. VS Code reads [.vscode/settings.json](.vscode/settings.json). Keep both files in sync when changing the palette.

</details>
