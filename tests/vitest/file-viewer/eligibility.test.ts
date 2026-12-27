import {
  BINARY_VIEWER_EXTENSIONS,
  TEXT_VIEWER_EXTENSIONS,
  VASP_VIEWER_STEMS,
} from '#lib/constants.ts'
import {
  is_auto_renderable_filename,
  is_matterviz_filename,
  normalize_browser_supported_filename,
  should_encode_filename_as_base64,
} from '#lib/file-viewer/eligibility.ts'
import { expect, test } from 'vite-plus/test'

// Empty and non-string inputs neither predicate accepts
const non_filenames = [``, null, undefined, 42, true].map((val) => [val, false] as const)

test.each([
  [`structure.cif`, true],
  [`C:\\data\\movie.traj`, true],
  [`bands.bxsf.gz`, true],
  [`density.cube.deflate`, true],
  [`CHGCAR.z`, false], // Unix compress (LZW) has no decoder
  [`vaspout.h5`, true],
  [`vaspwave.h5`, true],
  [`md_run.hdf5`, true],
  [`data.h5`, false],
  [`structure.cif.zip`, true], // single-file ZIPs inflate in the webview
  [`movie.xyz.xz`, false],
  [`movie.xyz.gz.gz`, true],
  [`movie.xyz.xz.gz`, false],
  [`md/notes.log`, false],
  [`simulation/params.out`, false],
  [`relax/data.json`, false],
  [`notes.txt`, false],
  [`md_run.xtc`, false],
  // a VASP name in a source, notebook, image or archive file names its subject, not its
  // format; VS Code auto-render used to pop a failing viewer for these
  [`write_poscar.py`, false],
  [`test_xdatcar.ipynb`, false],
  [`contcar_reader.rs`, false],
  [`CHGCAR.png`, false],
  [`POSCAR.tar.gz`, false],
  [`CHG`, true],
  [`nvt.XDATCAR`, true],
  [`XDATCAR.1`, true],
  [`Fe.upf.gz`, true],
  [`POTCAR`, true],
  [`Fe_POTCAR`, true],
  [`write_potcar.py`, false],
  [`POTCAR.spec`, false],
  // Unsupported VASP outputs and run inputs only send the host to a parser that answers
  // `Unable to determine file format`, so the predicate must not offer them
  ...[`INCAR`, `KPOINTS`, `calc/INCAR`, `si_incar.txt`, `run.xml`].map(
    (filename) => [filename, false] as const,
  ),
  ...non_filenames,
] as const)(`is_matterviz_filename(%s) returns %s`, (filename, expected) => {
  expect(is_matterviz_filename(filename)).toBe(expected)
})

test.each([
  // Obvious structure / trajectory / volumetric / Fermi
  [`structure.cif`, true],
  [`molecule.xyz`, true],
  [`atoms.extxyz.gz`, true],
  [`crystal.poscar`, true],
  [`movie.traj`, true],
  [`POSCAR`, true],
  [`XDATCAR`, true],
  [`OUTCAR`, true],
  [`relax/OUTCAR.gz`, true],
  [`vasprun.xml`, true],
  [`run1.vasprun.xml.gz`, true],
  [`notvasprun.xml`, false],
  [`CHGCAR`, true],
  [`density.cube`, true],
  [`band.bxsf.gz`, true],
  [`vaspout.h5`, true],
  [`Si.vaspwave.h5.gz`, true],
  [`md_npt_300K.h5`, true],
  [`Fe.upf`, false], // often read as text
  [`POTCAR`, false],
  [`simulation.traj.h5`, true],
  // Not auto-rendered: keyword heuristics, JSON/YAML, generic data
  [`structure.json`, false],
  [`crystal.json.gz`, false],
  [`phono3py.yaml`, false],
  [`data.json.gz`, false],
  [`trajectory.dat`, false],
  [`npt.log`, false],
  [`relax.out`, false],
  [`nvt.data`, false],
  [`si_md.log`, false],
  [`data.hdf5`, false],
  [`simulation.trr`, false],
  [`run.xtc`, false], // no decoder: auto-opening only showed an error
  [`README.md`, false],
  [`package.json`, false],
  ...non_filenames,
] as const)(`is_auto_renderable_filename(%s) returns %s`, (filename, expected) => {
  expect(is_auto_renderable_filename(filename)).toBe(expected)
})

test.each([
  [`movie.xyz.gz`, `movie.xyz`],
  [`movie.extxyz.deflate`, `movie.extxyz`],
  [`movie.traj.z`, null],
  [`movie.xyz.bz2`, null],
  [`movie.xyz.gz.gz`, `movie.xyz`],
  [`movie.xyz.xz.gz`, null],
])(`normalizes browser compression for %s`, (filename, expected) => {
  expect(normalize_browser_supported_filename(filename)).toBe(expected)
})

test.each([
  [`movie.xyz`, false],
  [`movie.traj`, true],
  [`movie.h5`, true],
  [`structure.cif.gz`, true],
])(`base64 policy for %s is %s`, (filename, expected) => {
  expect(should_encode_filename_as_base64(filename)).toBe(expected)
})

// The host vocabularies (what VS Code's package.json and JupyterLab register) and the
// predicate must never disagree: a host would otherwise offer a format the viewer cannot
// open, or hide one it gained.
test.each([...TEXT_VIEWER_EXTENSIONS, ...BINARY_VIEWER_EXTENSIONS])(
  `MatterViz can open md_run.%s`,
  (extension) => {
    expect(is_matterviz_filename(`md_run.${extension}`)).toBe(true)
  },
)

// The extensionless entries earn their place by matching a bare uppercase VASP filename.
test.each(VASP_VIEWER_STEMS.map((filename) => filename.toUpperCase()))(
  `%s opens without an extension`,
  (filename) => {
    expect(is_matterviz_filename(filename)).toBe(true)
  },
)
