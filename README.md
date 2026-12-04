# Bac2Bac

Desktop app (Electron, Windows) to see and organise an electronic component storage cabinet — a *servante* of drawers (*tiroirs*) full of small bins (*bacs*) — and to find, for a KiCad board, which bin every part comes from.

The stock list is a plain CSV file (`bacs.csv`) that is shared with a KiCad plugin which writes the bin of each part into the BOM. Bac2Bac reads and writes that same file directly.

![Bac2Bac](docs/screenshot.png)

## Features

- **Cabinet view** — every drawer shown in its own colour, with each bin's value, type and package.
- **Rearrange** — drag a bin onto another one to move it (swap if occupied, Ctrl to stack), onto a drawer front to use its first free bin, or to the *CARTE* list (parts kept outside the cabinet).
- **Add, edit and delete parts** — including parts already in stock but not yet in the CSV. "Add similar" makes series of values quick.
- **Drawers** — create, edit (name, colour, bins across/deep) and delete drawers.
- **Safe saving** — nothing is written until *Save*. *Save* first shows a review of every change (moves, swaps, additions, edits, deletions) with warnings for likely slips: a bin that now holds several parts, a part already stocked in another bin, deletions. Undo/Revert, a `bacs.csv.bak` backup on every save, atomic writes, and detection of changes made to the file by another program (e.g. the KiCad plugin).
- **Journal of changes** — every save (and every drawer change) is written in plain words to `bacs.journal.md`, next to `bacs.csv`, with an optional note. The *Journal* window (Ctrl+J) shows it newest first, with the unsaved changes on top; tick each line once it is done in the real drawers so the cabinet keeps matching the CSV, and click a bin to show it in the main window.
- **Separate windows** — the PCB view and the BOM can each be moved to their own window (⧉ button, or *Window* menu), e.g. on a second screen; everything stays linked to the main window. Close the window to put the panel back. Open windows and their positions are remembered.
- **KiCad Interactive HTML BOM** — open an [InteractiveHtmlBom](https://github.com/openscopeproject/InteractiveHtmlBom) `.html` file to see the BOM, the cabinet and the PCB together:
  - click a BOM line → its drawer opens, its bin is selected and its parts light up on the PCB;
  - click a part on the PCB → its BOM line and bin are selected;
  - bins needed by the board are marked with their quantity, sorted in picking order, with "picked" checkboxes;
  - BOM lines that are not in stock get a **+ Stock** button to add them to the CSV, pre-filled.
- **Resizable columns** — drag the handles between columns (double-click to reset).
- **Search** — value, MPN, package, bin or reference (`/` to focus).

## CSV format

```csv
bac,type,valeur,boitier,mpn,farnell
A1,R,0R,0805,,
B5,C,100n,0805,,
E1,U,,SOIC-8,NE555D,
CARTE,J,USB_C,USB_C_Receptacle,,
```

| Column    | Meaning |
|-----------|---------|
| `bac`     | Location: drawer letter + bin number (`A1`, `B25`…), or `CARTE` for parts not stored in the cabinet |
| `type`    | Reference prefix: `R`, `C`, `L`, `D`, `U`, `Y`, `J`… |
| `valeur`  | Value in compact notation: `4k7`, `49R9`, `100n`, `2u2` |
| `boitier` | Package: `0805`, `SOT-23-5`, `SOIC-8`… |
| `mpn`     | Manufacturer part number |
| `farnell` | Farnell order code (opens the Farnell page from the details panel) |

Only the content changes when you save; column order and line endings are kept. A complete example is in [`bacs_example.csv`](bacs_example.csv).

## Download

Get the latest version from the [Releases page](https://github.com/lucococo/Bac2Bac/releases/latest):

- **`Bac2Bac-Setup-x.y.z.exe`** — installer (Start-menu and desktop shortcuts, uninstaller, no admin rights needed);
- **`Bac2Bac-x.y.z-portable.exe`** — single file, nothing to install (starts a bit slower).

The executables are not code-signed, so Windows SmartScreen may warn on first launch: click *More info › Run anyway*.

## Getting started (from source)

Requirements: [Node.js](https://nodejs.org/) 20 or newer, on Windows.

```sh
npm install
npm start
```

On first start the app looks for `bacs.csv` next to itself. Use **File › Open CSV…** to pick your file (or `bacs_example.csv` to try it out) — the choice is remembered.

### Build the Windows executable

```sh
npm run dist
```

This produces, in `dist/`, the installer `Bac2Bac-Setup-x.y.z.exe`, the portable `Bac2Bac-x.y.z-portable.exe`, and `win-unpacked/` (the same app as a plain folder).

### Publish a release

Releases are built and published by GitHub Actions ([`.github/workflows/release.yml`](.github/workflows/release.yml)) when a version tag is pushed:

```sh
# 1. set "version" in package.json, e.g. 1.1.0, then
git commit -am "Version 1.1.0"
git tag v1.1.0
git push && git push origin v1.1.0
```

The tag must match the version in `package.json`.

To change the icon, edit `build/icon.svg` (and `build/icon-small.svg` for 16–32 px) then run `npm run icon`.

## Settings

Settings are stored in `%APPDATA%\Bac2Bac\settings.json`: the CSV path, recent files, the last iBOM, the drawer layout, and which separate windows are open (and where). **File › Edit settings** opens it. Settings from the app's former name (Servante) are taken over automatically on first start.

```json
{
  "csv": "C:\\path\\to\\bacs.csv",
  "outsideLabel": "CARTE",
  "drawers": [
    { "id": "A", "name": "Résistances", "color": "#f4f4f2", "rows": 5, "cols": 8 }
  ]
}
```

`rows` × `cols` is the bin grid of a drawer (bin 1 is top-left, numbered row by row). On first run it is created from [`bac2bac.default.json`](bac2bac.default.json).

## How BOM lines are matched to bins

For each line of the iBOM, Bac2Bac looks in the **current** `bacs.csv`, in this order:

1. same MPN;
2. same Farnell code;
3. same type (from the reference prefix) + same value + same package. Values are compared numerically (`100nF` = `100n`, `2.2uF` = `2u2`, `100` = `100R`) and the package is read from the footprint name (`C_0603_1608Metric…` → `0603`);
4. otherwise the line is **not in stock** (it can be added with *+ Stock* or by dragging it onto a bin).

The inventory is the reference: the iBOM's own `Bac` column is a snapshot taken when the iBOM was generated and may be old, so it never places a part by itself. It is only used to choose between several bins holding the same part. A ⚠ is shown when it disagrees with the CSV, with what that bin holds now.

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| Ctrl+S | Save (after the review; Enter confirms) |
| Ctrl+Z | Undo |
| Ctrl+N | Add a part |
| Ctrl+O | Open CSV |
| Ctrl+I | Open iBOM |
| Ctrl+J | Journal of changes |
| F5 | Reload CSV from disk |
| / | Search |
| Delete | Delete the selected part |
| Esc | Clear selection |

## Project structure

```
main.js                 Electron main process: CSV/iBOM reading and writing, settings, menu
preload.js              Bridge between the main process and the page
renderer/index.html     Page layout
renderer/app.js         Cabinet, drawers, parts, BOM, matching, drag & drop, save review, panel sync
renderer/pcb.js         Canvas renderer for the iBOM board (outline, silkscreen, pads)
renderer/bomlist.js     BOM list drawing, shared by the main window and the BOM window
renderer/panel.html/.js PCB or BOM in a separate window (drawn from state sent by the main window)
renderer/journal.html/.js  Journal of changes window
renderer/style.css      Styles
bac2bac.default.json    Default drawer layout for a first run
build/                  Icon sources and generator
bacs_example.csv        Example stock file
```

## License

[MIT](LICENSE) © lucococo
