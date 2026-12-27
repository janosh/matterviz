# [MatterViz VSCode Extension]

[matterviz vscode extension]: https://marketplace.visualstudio.com/items?itemName=janosh.matterviz

**MatterViz** is a VSCode extension that renders crystal structures and MD / geometry-optimization trajectories in the editor.

## ✨ Features

### 🔬 **Structure Visualization**

- **Crystal Structures**: Visualize CIF, POSCAR, VASP, and other crystallographic formats
- **Molecular Systems**: Display XYZ, JSON, and YAML molecular structures
- **Interactive 3D Viewer**: Rotate, zoom, and explore structures
- **Atomic Properties**: View element information, bonding, and structural details

### 🎬 **Trajectory Analysis**

- **MD Trajectories**: Animate and analyze molecular dynamics simulations
- **Multi-format Support**: Handle TRAJ, ExtXYZ, HDF5, and compressed formats
- **Playback Controls**: Navigate through trajectory frames with timeline controls
- **Frame Analysis**: Extract and analyze individual frames from trajectories

### 🎨 **Customization**

- **Color Schemes**: Multiple built-in color schemes (Jmol, VESTA, Alloy, Pastel, etc.)
- **Visualization Modes**: Ball-and-stick, space-filling, wireframe representations
- **Export Options**: Save visualizations to PNG or export structure data to ASE XYZ and pymatgen JSON

## 🚀 Installation

Search for "MatterViz" in the VS Code Extensions marketplace.

## 📋 Usage

### Quick Start

1. **Open a structure file** in VS Code (`.cif`, `.poscar`, `.xyz`, `.json`, etc.)
2. **Right-click** the file in the explorer
3. **Select "Open with MatterViz"** from the context menu
4. **Or use the keyboard shortcut**: `Ctrl+Shift+V` (Windows/Linux) / `Cmd+Shift+V` (Mac)

Binary files MatterViz can decode (ASE `.traj`, `.h5`/`.hdf5`) open in MatterViz directly. To use a different editor for them, override `workbench.editorAssociations`, e.g. `"*.h5": "default"`.

### Supported File Formats

#### Structure Files

- **CIF** - Crystallographic Information Files
- **POSCAR/CONTCAR** - VASP structure files
- **XYZ/ExtXYZ** - Standard molecular coordinate formats
- **JSON** - JSON-formatted structure data (pymatgen, OPTIMADE)
- **YAML/YML** - YAML structure definitions

#### Trajectory Files

- **TRAJ** - ASE trajectory files
- **ExtXYZ** - Extended XYZ trajectories
- **HDF5/H5** - `flame` HDF5 trajectory formats
- **JSON** - `pymatgen` JSON trajectory formats

#### Fermi Surface Files

- **BXSF** - XCrySDen band structure format
- **FRMSF** - FermiSurfer format

#### Volumetric Data Files

- **CUBE** - Gaussian cube files
- **CHGCAR/ELFCAR/LOCPOT/AECCAR/PARCHG** - VASP volumetric output
- **3D + 2D views** - Switch between interactive isosurfaces and HKL/arbitrary Cartesian cross-sections with filled or contour rendering

#### Pseudopotential Files

- **UPF** - Quantum ESPRESSO pseudopotentials
- **POTCAR** - VASP pseudopotentials, one viewer for all elements of a compound

#### Compressed Files

All formats above are also supported with `.gz` compression.

#### JSON Files with Multiple Data Types

When a `.json` file contains recognized data (structures, band structures, DOS, convex hulls, phase diagrams, Fermi surfaces, Brillouin zones, XRD patterns, or tabular data), MatterViz opens a **JSON browser** with a navigable tree sidebar and visualization canvas. Renderable nodes are marked with colored badges -- click to render, or drag to a canvas edge to create a split view with multiple visualizations side by side. When both band structure and DOS data are found together, they're rendered as a combined Bands+DOS plot.

### Custom Editor Integration

MatterViz automatically registers as a custom editor for trajectory files such as `.traj`, `.h5`, `.hdf5`, `.xyz.gz`, etc.

### Remote SSH Support

MatterViz supports [VSCode](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-ssh)/[Cursor](https://open-vsx.org/extension/jajera/vsx-remote-ssh) remote SSH connections. Connect to your server via Remote SSH extension, and MatterViz should work just like it does locally.

- ✅ **Remote file access**: Visualize structures and trajectories on remote servers (HPC clusters, cloud instances, etc.)
- ✅ **No manual file transfer**: Files are read directly from the remote filesystem
- ✅ **File watching**: Changes to remote files are automatically detected and reloaded
- ⚠️ **File size limit**: Uncompressed ASE `.traj` and XYZ/EXTXYZ trajectories are read frame by frame off disk, at any size. Every other file is read into extension memory in one operation on both local and Remote SSH workspaces and rejected above 1 GiB to prevent memory issues, as is an XYZ/EXTXYZ file with a torn, non-finite or otherwise irregular frame sequence. Other text formats (e.g. JSON, POSCAR, CIF) above about 400 MiB are rejected because large-file loading currently supports trajectories only.
- ℹ️ **Parsing runs off the UI thread**: files below the 400 MiB streaming threshold are parsed in a Web Worker inside the editor tab, so the webview stays responsive while a large file loads. VS Code webviews cannot start workers from extension resources directly, so the webview fetches each worker script and starts it from a blob URL. Worker failures show an error. Trajectories above 400 MiB stay in the extension host, which opens them as a lazily decoded run, sends the webview a summary plus per-frame plot rows as they are extracted, and serves frames on request.

## ⚙️ Configuration & Customization

MatterViz provides extensive customization options through VSCode settings. Access these via:

- **Settings UI**: `File → Preferences → Settings` → Search for "MatterViz"
- **JSON Settings**: `Ctrl+Shift+P` → "Preferences: Open Settings (JSON)"

### Common Configuration Scenarios

#### 🎨 **Visual Appearance**

```json
{
  "matterviz.color_scheme": "Jmol",
  "matterviz.background_color": "#ffffff",
  "matterviz.background_opacity": 0.8,
  "matterviz.structure.show_image_atoms": true,
  "matterviz.structure.atom_radius": 1.2,
  "matterviz.structure.bond_thickness": 0.8
}
```

#### 🎬 **Trajectory Playback**

```json
{
  "matterviz.trajectory.auto_play": true,
  "matterviz.trajectory.fps": 10,
  "matterviz.trajectory.display_mode": "structure+plot",
  "matterviz.trajectory.plot_type": "time-series",
  "matterviz.trajectory.show_controls": true,
  "matterviz.trajectory.atom_type_mapping": { "1": "Si", "2": "O" }
}
```

`matterviz.trajectory.atom_type_mapping` names the bare integer atom types of LAMMPS dumps (`.lammpstrj`), which rarely carry an element column. Unmapped types are read as atomic numbers (type 1 = H, 2 = He, ...) with a warning, so set it per workspace (`.vscode/settings.json`) to match the simulation's input script.

#### 📊 **Plot Customization**

```json
{
  "matterviz.scatter.point.size": 5,
  "matterviz.scatter.line.width": 3,
  "matterviz.plot.display.x_grid": true,
  "matterviz.scatter.show_legend": "auto"
}
```

#### 🔧 **Performance Optimization**

```json
{
  "matterviz.trajectory.index_above_bytes": 10000000,
  "matterviz.structure.sphere_segments": 16
}
```

`matterviz.trajectory.index_above_bytes` (default 25 MB) is the single large-file threshold: XYZ/EXTXYZ, XDATCAR and LAMMPS dump files above it are indexed and decoded frame by frame on demand instead of being materialised up front. ASE `.traj` files are always indexed.

### Setting Categories

- **General** — Global appearance and behavior: `color_scheme`, `background_color`
- **Structure** — 3D structure visualization: `atom_radius`, `bond_thickness`, `show_cell_vectors`, `ambient_light`, `show_image_atoms`
- **Trajectory** — Animation and playback controls: `fps`, `auto_play`, `display_mode`, `show_controls`
- **Plots** — Scatter plots and histograms: `scatter.point.size`, `plot.display.x_grid`, `histogram.mode`
- **Performance** — Memory and processing options: `trajectory.index_above_bytes`, `structure.sphere_segments`

### Pro Tips

- **Reset to defaults**: Remove custom settings from your JSON config
- **Project-specific settings**: Use workspace settings (`.vscode/settings.json`) for per-project customization
- **Theme integration**: MatterViz automatically adapts to your VSCode color theme
- **Performance**: Reduce `sphere_segments` for better performance with large structures

## ⌨️ Keyboard Shortcuts

- `Ctrl+Shift+V` / `Cmd+Shift+V` → Render structure/trajectory with MatterViz

## 🐛 Bug Reporting

Run **"MatterViz: Report Bug"** from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`). It opens a [GitHub bug report](https://github.com/janosh/matterviz/issues/new?template=bug_report.yml) in your browser, already filled in with:

- Your OS and version
- VS Code or Cursor version
- MatterViz version
- Remote vs local session
- Files currently being rendered (your home folder shows as `~`)
- System resources and memory usage
- The last few lines of the **MatterViz** output channel

Unexpected errors also come with a **Report Bug** button, which fills in that error, its stack trace and the failing file's type and size. The file itself is never attached, but a parse error may quote a line of it, so check the report, describe what went wrong, then submit.

Render confirmations (which file was rendered, how many sites/frames) are logged to the **MatterViz** channel in the Output panel (`View → Output`) rather than shown as notifications; errors still appear as notifications.

## 📄 License

This extension is [MIT-Licensed](./license).

## 🔗 Related Projects

- **✅ MatterViz Web**: [matterviz.janosh.dev](https://matterviz.janosh.dev)
- **✅ MatterViz for Python**: the same viewers as [Jupyter](https://jupyter.org)/[Marimo](https://marimo.io) notebook widgets: `pip install matterviz`. See the [notebook guide](https://matterviz.janosh.dev/guides/notebooks) and the [`matterviz` package on PyPI](https://pypi.org/project/matterviz).

## 🤝 Contributing

We welcome contributions! Please see our [Contributing Guide](../../contributing.md) for details.

## 🛠️ Development

The extension bundles source from the repository and uses shared dependencies from the root installation. Install both root and extension dependencies before building.

```bash
git clone https://github.com/janosh/matterviz
cd matterviz
pnpm install --no-lockfile
pnpm -C extensions/vscode install --ignore-workspace --no-lockfile
cd extensions/vscode
pnpm run build
vsce package  # creates .vsix for local install
```

### Publishing

[Open VSX](https://open-vsx.org/extension/janosh/matterviz) is published by `.github/workflows/publish.yml` on release; only the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=janosh.matterviz) upload is manual:

```bash
cd extensions/vscode
npm run package

# VS Code Marketplace (requires `brew install azure-cli` for auth)
az login --allow-no-subscriptions --scope https://app.vssps.visualstudio.com/.default
TOKEN=$(python3 -c "import json,os;c=json.load(open(os.path.expanduser('~/.azure/msal_token_cache.json')));print(next(t['secret'] for t in c['AccessToken'].values() if 'vssps.visualstudio.com' in t.get('target','')))")
vsce publish --no-dependencies -p "$TOKEN"
```
