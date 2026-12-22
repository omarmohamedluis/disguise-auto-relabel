# Auto Relabel project storage

**Status** — Proposed for a future release. The plugin still uses browser storage. The file operations below were tested separately in a disposable directory.

## Decision

Store one UTF-8 JSON document per Designer project folder. Copying the whole project should carry its naming rules and protected layers to the next server. Replacing the plugin should leave those settings intact.

```text
My Show/
├── My Show.d3
├── objects/
├── Plugins/
│   └── auto-relabel/
└── AutoRelabel/
    ├── settings.json
    └── settings.backup.json
```

JSON fits a small collection of preferences and layer IDs. It is easy to inspect, copy and restore during a show. SQLite would make more sense if we needed searchable history or more complex transactions. Neither format solves project transfer or multiple writers by itself.

This layout assumes one settings set per folder. Multiple show files in the same folder would share it. Test that assumption with **Save As** before release.

## What happens today

Designer saves layer names in the project. Auto Relabel stores its own preferences in [browser localStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage), scoped to the browser profile and origin.

| Current key | Contents | Risk when moving a show |
| --- | --- | --- |
| `autoRelabel.settings.v3` | Auto-rename, Strip extension and template overrides by Designer class | A different browser may have defaults or preferences from another project. |
| `autoRelabel.ignored.v1:<director>:<projectPath>` | Ignored layer UIDs | Changing the Director or path can hide the existing list, even on the same machine. |

**The main risk is losing name protection.** A layer can keep its custom name after copying the show and still be overwritten the next time someone runs **Relabel all**.

## What should travel

| Scope | Data |
| --- | --- |
| Project | Auto-rename, Strip extension, per-type template overrides, ignored layer UIDs, schema version and revision |
| Local operator | Last selected type tab, if we decide to remember it |
| Session | Develop, Follow Designer, pinned track, log, previews, pending renames and Live Update subscriptions |

### Example settings.json

```json
{
  "schemaVersion": 1,
  "revision": 7,
  "enabled": true,
  "stripExt": true,
  "templates": {
    "VariableVideoModule": {
      "template": "{video} | {mapping}",
      "stripExt": true
    },
    "AudioModule": {
      "stripExt": false
    }
  },
  "ignoredLayerUids": [
    "0x1234567890abcdef"
  ]
}
```

- `schemaVersion` identifies the file format. Increment `revision` after each successful save to detect stale edits.
- `enabled` controls Auto-rename. The root `stripExt` is the fallback for types without an override.
- Key templates by Designer class. A missing `template` uses that type's first three suggested tokens, so the Audio example adapts to the available fields.
- Keep UIDs as unique hexadecimal strings to avoid JavaScript integer precision loss. Preserve IDs from other tracks and temporarily missing layers. A duplicate with a new UID starts unprotected.

## What we verified in Designer

Tests ran through the plugin's registered Python module in **Designer r34.4.1 Starter on Windows**. The working directory matched the active project root. A read-only check opened the project file. All writes used a separate temporary folder under that root.

| Operation | Observed result |
| --- | --- |
| Create a directory and write JSON | Succeeded, including UTF-8 text with an accented character, flush and `os.fsync`. |
| Read in another Python API call, modify and reopen | Succeeded. The backup retained the original revision. |
| Replace an existing file | `os.replace` was unavailable. `os.rename` returned Windows error 183 and left the original intact. |
| Rename to vacant filenames | Succeeded. The backup was readable between renames. The final main file held revision 3 and the backup held revision 2. |

The probe directory was removed. These checks cover one installation. Other releases, server permissions, crash recovery and multi-machine transfers still need testing. See the [Designer Python environment](https://developer.disguise.one/python-api/environment/) and [execution API](https://developer.disguise.one/python-api/execution-api/).

## Implementation plan

### Resolve the project and load settings

1. Use [Designer project and session status](https://developer.disguise.one/api/session/status/#get-project) to identify the open project and its Director. Disguise recommends directing [project file operations](https://developer.disguise.one/plugins/d3projects-access/) to the Director in a session.
2. Resolve and verify the project root in Designer Python. The reported `projectPath` can be relative. Check it against the open show before writing. Keep filenames fixed inside `AutoRelabel/` and reject paths outside it.
3. Load and validate the schema, revision, types, booleans and UID list before enabling any rename action. Loading settings must never trigger a rename.
4. On reconnect or project change, cancel queued work and reload. Discard responses belonging to the previous project.

### Migrate once

A valid project file takes priority. If both files are absent, check for interrupted saves before treating the project as new. On the original machine, reuse [readSettings](web/static/js/layer-types.js) for older browser settings and import only the ignored list matching the current Director and project path. Preview the imported counts because templates may be shared across projects.

Save and read back the result before marking migration complete. Leave browser data intact for rollback. If the project already moved without its settings, recover them from the original machine before running a batch. A fresh browser cannot reconstruct ignored UIDs from layer names.

### Save and recover

- Route changes through one writer on the Director. Serialize the revision check and write together. If another window has saved a newer revision, reload before merging or retrying.
- Debounce template typing. Save **Ignore** and **Unignore** immediately. Show outstanding or failed saves in the UI and log.
- Write a temporary file in the same directory, flush, sync, close, reopen and validate it. On first save, rename it to the vacant main filename.
- For updates, move the older backup aside, rename the validated main file to the backup, then rename the temporary file to the main filename. Verify the new main file before removing the older backup. Never replace a good backup with a corrupt main file.
- **This rotation is recoverable but not atomic.** A reader may find the main file missing between renames. Serialize reads with writes. After an interruption, validate the backup and offer recovery. Flag any temporary file for review.
- If the project cannot be identified, settings are unreadable, a schema is newer than supported or a save fails, pause automatic and manual renames. Keep the files intact and show the reason. Never silently replace the ignored list with an empty one.

## Acceptance checks

- [ ] Move a show to another server, change its path and Director, and verify templates, extension preferences and ignored UIDs across tracks.
- [ ] Check which copy, backup, restore and synchronization workflows include `AutoRelabel/`. Until verified, explicitly include it in transfers.
- [ ] Verify UID stability after copying, saving under another name and restoring a backup. Confirm duplicates remain independent.
- [ ] Test simultaneous windows, a Director switch during a save, read-only folders, corrupt JSON and interruption at each rename step.
- [ ] Confirm **Auto-rename**, **Rename**, **Relabel type** and **Relabel all** respect protection after recovery. Repeat on supported Designer versions and server hardware.
- [ ] Upgrade or reinstall the plugin and verify the project settings survive.

A future **Export presets** and **Import presets** feature could transfer templates and extension preferences between shows while leaving ignored UIDs and Auto-rename with their original project.
