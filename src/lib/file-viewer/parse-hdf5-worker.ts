// The parse worker for HDF5 files. A separate entry, so that builds shipping each worker as one
// file can leave h5wasm (~5 MB) out of the one every other file loads (see hdf5_free_parse_worker
// in src/vite-plugins.ts).
// oxlint-disable-next-line eslint-plugin-import/no-unassigned-import -- serves on load
import './parse-worker.ts'
