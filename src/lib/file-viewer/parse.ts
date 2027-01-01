// Worker-safe file parsing with no Svelte or DOM imports.
import {
  BINARY_VIEWER_EXT_REGEX,
  is_vaspwave_filename,
  PSEUDOPOTENTIAL_FILE_REGEX,
  STRUCTURE_EXTENSIONS_REGEX,
  VASP_VOLUMETRIC_REGEX,
  XYZ_EXTXYZ_REGEX,
} from '#lib/constants.ts'
import { fermi_data_from_json, parse_fermi_file } from '#lib/fermi-surface/parse.ts'
import { format_bytes } from 'svelte-widgets/format'
import {
  as_text,
  classify_payload,
  content_byte_size,
  MAX_STRING_CHARS,
  strip_compression_extensions,
} from '#lib/io/decompress.ts'
import { parse_volumetric_file } from '#lib/isosurface/parse.ts'
import { parse_vaspwave_charge } from '#lib/isosurface/parse-vaspwave.ts'
import type { PseudopotentialEntry } from '#lib/pseudopotential/index.ts'
import { read_pseudopotentials } from '#lib/pseudopotential/sources.ts'
import type { StructureToolPrediction } from '#lib/structure/prediction.ts'
import { prediction_from_json } from '#lib/structure/prediction.ts'
import {
  type CifSelection,
  parse_structure_file,
  parse_xyz,
  structure_from_json_value,
} from '#lib/structure/parse.ts'
import {
  is_indexable_trajectory_filename,
  is_single_frame_trajectory,
  KNOWN_FORMAT_EXT_REGEX,
} from '#lib/trajectory/format-detect.ts'
import { base64_to_array_buffer } from '#lib/utils.ts'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import type {
  OpenTrajectoryOptions,
  ParseProgress,
  TrajectoryRun,
  TrajectoryRunSummary,
  TrajectorySource,
} from '#lib/trajectory/index.ts'
import type { BandGridData, FermiSurfaceData } from '#lib/fermi-surface/types.ts'
import type { VolumetricFileData } from '#lib/isosurface/types.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { BinaryPhaseDiagram } from '#lib/phase-diagram/types.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import type { VaspoutElectronicData } from '#lib/trajectory/parse/vaspout-electronic.ts'
import {
  is_trajectory_file,
  open_trajectory,
  trajectory_from_json,
  VaspoutElectronicOnlyError,
} from '#lib/trajectory/parse/index.ts'
import { is_magres_content, is_magres_json } from '#lib/structure/parsers/magres.ts'
import { is_orca_output, parse_orca } from '#lib/structure/parsers/nmr-output.ts'
import {
  is_vasp_nmr_output,
  parse_vasp_outcar_structure,
} from '#lib/trajectory/parse/outcar.ts'
import { is_ase_json } from '#lib/trajectory/parse/ase-json.ts'
import { collect_parse_warnings } from '#lib/trajectory/parse/shared.ts'
import { type LargeFileMarker, parse_large_file_marker } from './host-transfer.ts'
import {
  type ViewType,
  FERMI_FILE_RE,
  VOLUMETRIC_EXT_RE,
  type RenderableType,
} from './types.ts'
import { detect_view_type, volume_json_to_isosurface_input } from './detect.ts'

// Maps RenderableType to ViewType for direct rendering.
// Types not listed here fall through to json_browser (which can render all types
// via mount_viewer, giving the user a tree view alongside the viz).
// structure and volumetric have special handling in parse_file_content below.
const DETECTION_TO_VIEW_TYPE: Partial<Record<RenderableType, ViewType>> = {
  convex_hull: `convex_hull`,
  phase_diagram: `phase_diagram`,
}

// Discriminated on `type`, so consumers narrow with `result.type === '...'` instead of
// casting `data`. The one place the shape is only known dynamically (detect_view_type on
// parsed JSON) casts once, below, rather than pushing that cast onto every reader.
// `warnings`: the parser's recoverable issues (skipped rows, guessed elements, placeholder
// cells, truncated grids), shown by the viewer as one dismissible notice
type Result<Type extends ViewType, Data> = {
  type: Type
  data: Data
  filename: string
  warnings?: string[]
}

export type CifFile = CifSelection & { filename: string }

export type ParseResult =
  | Result<`trajectory`, TrajectoryRun>
  | (Result<`structure`, AnyStructure> & {
      prediction?: StructureToolPrediction
      cif?: CifFile
    })
  | Result<`fermi_surface`, BandGridData | FermiSurfaceData>
  | Result<`isosurface`, VolumetricFileData>
  | Result<`convex_hull`, PhaseData[]>
  | Result<`phase_diagram`, BinaryPhaseDiagram>
  | Result<`pseudopotentials`, PseudopotentialEntry[]>
  | Result<`json_browser`, unknown>
  | Result<`vaspout_electronic`, VaspoutElectronicData>

// Same shape as it crosses the worker boundary: a live TrajectoryRun cannot be cloned, so the
// worker sends a summary and the main thread rebuilds a run around a MessagePort.
export type WireParseResult =
  | Exclude<ParseResult, { type: `trajectory` }>
  | Result<`trajectory`, TrajectoryRunSummary>

// A file past the host's inline-transfer limit arrives as a `LARGE_FILE:` marker
// instead of its contents, and is served frame by frame over the host's
// postMessage bridge. That bridge is imported lazily: this module also runs in a
// Web Worker, where no host exists and a marker never arrives, so the import
// stays off the worker's critical path.
const resolve_large_file = async (
  marker: LargeFileMarker,
  filename: string,
): Promise<ParseResult> => {
  if (!is_indexable_trajectory_filename(filename)) {
    throw new Error(
      `Large-file loading is only supported for indexed trajectories: ${filename}`,
    )
  }
  const { request_large_file_content } = await import(`./host-bridge.ts`)
  console.info(`Handling large file: ${filename} (${format_bytes(marker.file_size)})`)
  return {
    type: `trajectory`,
    data: await request_large_file_content(marker.file_path, filename),
    filename,
  }
}

// Host-configurable loading knobs forwarded to open_trajectory (VS Code settings reach the
// webview this way; the defaults otherwise come from DEFAULTS.trajectory), plus
// single_frame_trajectories: the trajectory viewer reads a one-frame XYZ, XDATCAR or LAMMPS
// dump as a trajectory, where the file viewer opens it as a structure
export type TrajectoryLoadOptions = Pick<
  OpenTrajectoryOptions,
  `hdf5_group_path` | `index_above_bytes` | `atom_type_mapping`
> & { single_frame_trajectories?: boolean; prefer_structure?: boolean }

const trajectory_result = async (
  source: TrajectorySource,
  filename: string,
  load_options: TrajectoryLoadOptions,
  on_progress?: (progress: ParseProgress) => void,
): Promise<ParseResult> => {
  try {
    const {
      single_frame_trajectories: _classified,
      prefer_structure: _structure,
      ...open_options
    } = load_options
    const data = await open_trajectory(source, { ...open_options, filename, on_progress })
    return { type: `trajectory`, filename, data }
  } catch (error) {
    if (error instanceof VaspoutElectronicOnlyError)
      return { type: `vaspout_electronic`, filename, data: error.electronic }
    throw error
  }
}

// Parse a volumetric file (null when not one), collecting its warnings onto the result
const volumetric_result = (content: string, filename: string): ParseResult | null => {
  const { value: data, warnings } = collect_parse_warnings(() =>
    parse_volumetric_file(content, filename),
  )
  return data && { type: `isosurface`, data, filename, warnings }
}

// Parse a structure, collecting its warnings onto the result (not the console: the viewer
// shows them). Its id is the filename without extension.
const structure_result = (
  parse: () => AnyStructure,
  filename: string,
): Extract<ParseResult, { type: `structure` }> => {
  const { value, warnings } = collect_parse_warnings(parse)
  const id = filename.replace(/\.[^/.]+$/, ``)
  return { type: `structure`, data: { ...value, id }, filename, warnings }
}

// Route file content to the parser for its format and wrap the result with its view type
export const parse_file_content = async (
  source: TrajectorySource,
  filename: string,
  is_base64 = false,
  load_options: TrajectoryLoadOptions = {},
  on_progress?: (progress: ParseProgress) => void,
): Promise<ParseResult> => {
  // Oversized files never carry their own bytes — the host sends a marker and
  // serves frames on demand. Check before anything tries to parse the marker text.
  const large_file_marker = typeof source === `string` && parse_large_file_marker(source)
  if (large_file_marker) return resolve_large_file(large_file_marker, filename)

  // Handle base64-encoded compressed/binary files by converting them first
  if (is_base64) {
    if (typeof source !== `string`)
      throw new TypeError(`Base64 payload for ${filename} is not text`)
    const payload = await classify_payload(new Blob([base64_to_array_buffer(source)]), [
      filename,
    ])
    source = payload.content
    filename = payload.filename
  }

  // Raw payloads come from open_material after decompression/classification: HDF5 and text as
  // Blobs. HDF5 is read lazily, as is text past one JS string, which only the indexed
  // trajectory readers take (in chunks); other text decodes here, off the main thread.
  if (typeof source !== `string`) {
    if (is_vaspwave_filename(filename)) {
      const buffer = source instanceof Blob ? await source.arrayBuffer() : source
      const data = await parse_vaspwave_charge(buffer, filename)
      return { type: `isosurface`, data, filename }
    }
    if (
      BINARY_VIEWER_EXT_REGEX.test(filename) ||
      content_byte_size(source) > MAX_STRING_CHARS
    ) {
      return trajectory_result(source, filename, load_options, on_progress)
    }
    // UTF-16 by its byte-order mark, like every other text payload (see blob_text)
    source = as_text(source instanceof Blob ? await source.arrayBuffer() : source)
  }
  // A host that decodes the file itself may keep a UTF-8 BOM (Node's Buffer.toString does), which
  // JSON.parse rejects; the text parsers already skip it as whitespace
  const content = source.replace(/^\uFEFF/, ``)

  // Match on the basename in case filename retains a directory prefix
  const basename = filename.split(/[\\/]/).pop() ?? filename
  if (FERMI_FILE_RE.test(basename))
    return { type: `fermi_surface`, data: parse_fermi_file(content, filename), filename }
  // .cube, CHGCAR, AECCAR*, ELFCAR, LOCPOT, PARCHG. A VASP name only decides when no
  // extension does: chgcar_structure.cif is a CIF, LOCPOT_slab.json a structure JSON.
  const own_name = strip_compression_extensions(basename)
  const names_other_format =
    KNOWN_FORMAT_EXT_REGEX.test(own_name) || STRUCTURE_EXTENSIONS_REGEX.test(own_name)
  if (PSEUDOPOTENTIAL_FILE_REGEX.test(own_name) && !names_other_format) {
    const data = read_pseudopotentials([{ filename: basename, text: content }])
    return { type: `pseudopotentials`, data, filename }
  }
  const is_cube = VOLUMETRIC_EXT_RE.test(basename)
  if (is_cube || (VASP_VOLUMETRIC_REGEX.test(basename) && !names_other_format)) {
    const result = volumetric_result(content, filename)
    if (result) return result
    // a VASP name over structure content (POSCAR_from_CHGCAR) falls through to the parsers
    if (is_cube) throw new Error(`Failed to parse volumetric file: ${filename}`)
  }

  // JSON first, before filename heuristics mistake convex-hull.json for the nve keyword. Content
  // that looks like JSON under a name no format claims (hull.txt, an extensionless download) is
  // JSON too: the structure parser would pull one nested structure out of a hull or a doc.
  const named_json = /\.json$/i.test(filename)
  let parsed_json: unknown
  try {
    if (named_json || (!names_other_format && /^\s*[[{]/.test(content)))
      parsed_json = JSON.parse(content)
  } catch (cause) {
    if (named_json)
      throw new Error(`Invalid JSON in ${filename}: ${to_error(cause).message}`, { cause })
  }
  const is_json = parsed_json !== undefined
  if (is_json) {
    if (
      is_plain_object(parsed_json) &&
      typeof parsed_json.schema === `string` &&
      parsed_json.schema.startsWith(`matterviz-prediction-`)
    ) {
      const prediction = prediction_from_json(parsed_json)
      return { type: `structure`, data: prediction.input, prediction, filename }
    }
    if (is_magres_json(parsed_json))
      return structure_result(() => structure_from_json_value(parsed_json), filename)
    const detected = detect_view_type(parsed_json)
    if (detected === `structure`) {
      // Structure JSON needs normalization (OPTIMADE, fractional coords, etc.); a shape that
      // looks like a structure but fails the detailed parse still gets the JSON browser.
      // Built from the parsed value, without parsing the text again (JSON.parse is ~40% of
      // opening a 20 MB structure JSON).
      try {
        return structure_result(() => structure_from_json_value(parsed_json), filename)
      } catch {
        return { type: `json_browser`, data: parsed_json, filename }
      }
    }
    if (detected === `volumetric`) {
      const data = volume_json_to_isosurface_input(parsed_json)
      return { type: `isosurface`, data, filename }
    }
    if (detected === `fermi_surface` || detected === `band_grid`)
      return { type: `fermi_surface`, data: fermi_data_from_json(parsed_json), filename }
    if (detected) {
      // detect_view_type already matched the payload against each type's shape, so this is
      // the one place the mapping from detection to data type is established
      return {
        type: DETECTION_TO_VIEW_TYPE[detected] ?? `json_browser`,
        data: parsed_json,
        filename,
      } as ParseResult
    }
  }

  // A pymatgen Trajectory, an ASE JSON database or a {frames: [...]} document is a trajectory
  // whatever it is named (run1.json)
  const trajectory_json =
    is_plain_object(parsed_json) &&
    (parsed_json[`@class`] === `Trajectory` ||
      Array.isArray(parsed_json.frames) ||
      is_ase_json(parsed_json))
  const trajectory_named =
    is_trajectory_file(filename, content) ||
    (load_options.single_frame_trajectories && is_single_frame_trajectory(filename, content))
  if (is_json) {
    // Read from the parsed value, not the text again (JSON.parse dominates opening a large
    // trajectory JSON). A misshapen one, or a trajectory-looking name over other JSON
    // (nve-config.json), gets the JSON browser instead of failing the render.
    if (trajectory_json || trajectory_named) {
      try {
        const data = trajectory_from_json(parsed_json, {
          filename,
          source_bytes: content.length,
        })
        return { type: `trajectory`, filename, data }
      } catch {}
    }
    return { type: `json_browser`, data: parsed_json, filename }
  }
  // A static NMR output belongs in Structure even when its filename (e.g. OUTCAR)
  // usually identifies a trajectory. Trajectory explicitly requests the full run.
  if (is_vasp_nmr_output(content, basename)) {
    // A global regex resumes after the first table. Stop after the second.
    const positions = /POSITION[ \t]+TOTAL-FORCE/g
    if (
      !load_options.prefer_structure &&
      (load_options.single_frame_trajectories ||
        (positions.test(content) && positions.test(content)))
    )
      return trajectory_result(content, filename, load_options, on_progress)
    return structure_result(() => parse_vasp_outcar_structure(content), filename)
  }
  if (!names_other_format && is_orca_output(content))
    return structure_result(() => parse_orca(content), filename)
  if (trajectory_named && !is_magres_content(content)) {
    // When dropped directly onto Structure, XYZ uses its last complete frame.
    if (load_options.prefer_structure && XYZ_EXTXYZ_REGEX.test(own_name))
      return structure_result(() => parse_xyz(content), filename)
    return trajectory_result(content, filename, load_options, on_progress)
  }

  // Volumetric data under a structure-like name (Si.vasp, vaspkit's SPIN_UP.vasp) is still
  // volumetric; the structure parser would read its header and drop the grid. Only a sniff:
  // content that merely resembles a grid header and fails to parse is left to the parsers
  // below, while VASP-named and .cube files surface their parse errors above.
  try {
    const volumetric = volumetric_result(content, filename)
    if (volumetric) return volumetric
  } catch {}

  // CIF, POSCAR, XYZ, ...: parse_structure_file throws descriptive reasons on failure but can
  // still return zero atoms (a CIF with cell params but no _atom_site records)
  let cif: CifFile | undefined
  const result = structure_result(
    () =>
      parse_structure_file(content, filename, (selection) => {
        cif = { ...selection, filename }
      }),
    filename,
  )
  if (cif) result.cif = cif
  if (!result.data.sites?.length) throw new Error(`No atoms found in ${filename}`)
  return result
}
