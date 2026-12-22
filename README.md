# Auto Relabel

Auto Relabel names layers in Disguise Designer using a separate template for each layer type. A video layer playing `Intro.mov` on `Main LED` at normal speed becomes `Intro | Main LED | 1`.

## Install

Create `Plugins/auto-relabel/` in your Designer project and copy the contents of this repository into it.

## Name layers

**Follow Designer** follows the active track by default. Selecting a different track pins the plugin to it. Enable **Follow Designer** again to resume following. The track and layer type menus refresh the track list and layers before opening.

Choose a layer type above **Name template**. Each tab shows how many layers of that type are on the track. Click a suggested token or use **Insert token** to add any readable field at the cursor.

The default template joins the first three suggested tokens with ` | `. Suggestions depend on the fields Designer exposes for that type. If fewer than three fields are readable, the plugin adds `{module}` once and uses the available tokens.

| Layer type | Default template | More tokens to try |
| --- | --- | --- |
| Video | `{video} \| {mapping} \| {speed}` | `{brightness:1}`, `{blendMode}` |
| Audio | `{track} \| {output} \| {volume}` | `{balance}`, `{mode}` |
| Web | `{bookmark} \| {mapping} \| {Command}` | `{width}`, `{height}` |
| Bitmap | `{bitmap} \| {mapping} \| {size}` | `{rotation}`, `{brightness}` |

Use `{module}` for the layer type and `:1` for one decimal place. Empty values drop their preceding separator. If all tokens are empty, **No template value** appears and the layer keeps its name.

**Develop** shows the module types Designer exposes, including those absent from the track. You can prepare their templates using the suggested fields. Once a layer exists, the plugin uses its actual fields. **Develop** resets when the plugin reopens.

## Choose what gets renamed

| Control or status | Behavior |
| --- | --- |
| **Up to date** | The name matches the preview. With **Auto-rename** enabled, changes to the clip, mapping or template fields update the name. |
| **Pending update** | The name differs from the preview. Automatic updates leave it alone, including on new or duplicated layers. |
| **Rename** | Applies the preview to one layer. |
| **Ignore** | Protects any layer from Auto-rename and both batch actions, even when its name is already up to date. |
| **Relabel type** | Applies the selected type's template to layers of that type on this track. |
| **Relabel all** | Applies each layer's own template across all types on this track. |

Both batch actions include custom names and skip ignored layers, even with **Auto-rename** off.

The **Ignored** tab appears when the track has protected layers. Its counter shows how many. Open it to see those layers and click **Unignore** to remove protection without changing the name. If the name still differs from the preview, the layer returns to **Pending update**.

When you edit a template or change **Strip extension**, Auto-rename waits 600 ms after the last edit. It updates only layers of that type that were up to date when you started editing. A manual rename during that delay takes priority.

## Saved settings

The plugin stores templates and extension preferences by Designer class in browser `localStorage` under `autoRelabel.settings.v3`. Tracks share settings within the same browser profile and origin. Copying a project to another machine leaves these settings behind. Saved per-type templates take priority. A custom global template from older versions carries over to Video only.

Ignored layers are saved locally by layer UID under `autoRelabel.ignored.v1:<director>:<projectPath>`. Renaming a layer in Designer keeps its protection. A duplicate has its own UID and starts unprotected.

## Log

Open **Log** to see the last 200 events in this plugin window. It shows the Designer connection, active track, settings, template edits, ignored layers and rename results. Each batch reports how many names were confirmed and why other layers were skipped. **Unconfirmed** means the plugin could not verify the new name.

Filter the browser console by `[AUTO-RELABEL]` for the same events. Enable **Verbose** to include debug details such as token insertions, individual layers added or removed, and per-layer confirmations for batches of more than five layers. Warnings and errors use their respective console levels.

Typing and continuous field edits are grouped after a 400 ms pause. Unchanged background polls stay quiet. Repeated identical warnings and errors are limited to one every 15 seconds.

## Development

For browser testing, serve the plugin over HTTP and append `?director=HOST:PORT` to its URL. The header shows the Designer version. Open **Log** to see which scripts loaded.

[Designer project status](https://developer.disguise.one/api/session/status/#get-project) selects a profile from [scripts/versions.json](scripts/versions.json). The plugin retries when no project is open. It stops before registering Python if the release is older than r30.7, a script is missing or the version matches multiple profiles or none.

| Designer release | Script folder | Field reader | Single **Rename** |
| --- | --- | --- | --- |
| r30.7–r31.x | `r30.7-31.x/` | `evalResource` or `eval` | Python |
| r32.0–r32.2 | `r32.0+/` | `getSequencedValue` | Python |
| r32.3 and later | `r32.0+/` | `getSequencedValue` | Live Update with Python fallback |

[Live Update](https://developer.disguise.one/api/session/liveupdate/) watches layer values and the active track. If the GUI subscription is unavailable, the plugin checks the active track every two seconds. Automatic and batch renames use the [Python API](https://developer.disguise.one/python-api/execution-api/) to verify the previous name and, when following Designer, the active track before writing.

- **UI and templates** live in `index.html` and `web/static/`. The JavaScript modules handle the interface, per-type settings, template formatting and Designer connections.
- **Python scripts** live in `scripts/`. The loader combines `auto_relabel.py` and `display_value.py` with the selected adapter and reader.
- **New releases** use the last compatible profile. Only add a profile when the API changes. Set the previous profile's exclusive `until` to the new profile's inclusive `from`. Leave the last profile open-ended. Hotfixes share the same profile.
- **New adapters** must provide `_current_track()` and `_module_type(layer)`. The reader is a Python `lambda f, t` shared by snapshots and subscriptions. Keep scripts ASCII and Python 2.7 compatible. If only string writes change, reuse the folder and adjust `liveRename`.

### Tests

Run the simulated tests from the project root with Node.js 24 and Python 2.7 or 3. They run without Designer.

```sh
node --test tests/*.test.mjs
python -B tests/test_scripts.py
```

For a new profile, also check the displayed version, clips, mappings, manual edits and Undo in a test project.

### TODO colors

The [Todo+ palette](config.json) highlights `@bug` in pink, `@me` in blue and `@you` in mint. VS Code reads these settings from [.vscode/settings.json](.vscode/settings.json). Keep both files in sync when changing the palette.
