# View remote volumes over HTTP

Run this from the Matterviz checkout with Node 24.2+ to serve a cube or CHGCAR file on loopback. This fixture has two fields, so the demo colors the density surface by magnetization.

```sh
pnpm package:dist
node examples/remote-volume/server.ts src/site/isosurfaces/Fe-spin-CHGCAR.gz
```

In a second terminal run `pnpm exec vp dev`, open [the isosurface demo](http://localhost:3000/structure/isosurface) and expand **Connect to the local Node server** under **Remote volumes**. Move the slice or change the isovalue and **Color by** field. Closing the disclosure cancels pending fetches. Computations already running on the server finish.

The [client](./client.ts) fetches the structure and field metadata and supplies three callbacks to `<Structure>`. The [server](./server.ts) keeps the grids in memory and sends native-endian binary replies. This example assumes a trusted local machine with matching byte order.

- `geometry` extracts a signed isosurface in the original cell. The reply starts with a Uint32 component count, then Float32 positions and normals of that length, then Uint32 triangle indices. Cropping and tiling are outside this demo.
- `scalars` posts up to 48 MiB of Float32 Cartesian xyz triples and receives one Float32 value per vertex, including NaN outside a finite field.
- `slice` sends the Cartesian plane and pixel dimensions and receives up to 1024 × 1024 Float32 samples. The server caches one reply.

## Share selected replies offline

Save the request fields with their replies. Keep one entry per signed level and one per plane and resolution. A new palette or color range reuses the saved values. Missing queries report an error. For small grids, saving many meshes can cost more than sharing the grids.

```ts
import { create_snapshot_provider, type VolumeSnapshot } from 'matterviz'

// Inside the host, after answering a geometry request with a separate ESP field
const { signal, color_volume_id, ...level } = request
const { positions, normals, indices, lobes } = mesh
const snapshot: VolumeSnapshot = {
  volumes: volumetric_data, // RemoteVolume metadata only
  surfaces: [{ ...level, positions, normals, indices, lobes, colors: { esp: samples } }],
}
const volume_provider = create_snapshot_provider(snapshot)
// <Structure {structure} {volumetric_data} {volume_provider} {isosurface_settings} analyze_symmetry={false} />
```

Save the resolved `window` (including `frame` for skew supercells) and `interpolation`. For slices, save `{ volume_id, plane, resolution, data }` from the request and its row-major Float32 reply. A request hits a saved level within 1e-6 relative and a saved point, unit normal and optional up vector within 1e-9 (relative for coordinates above 1), so NumPy can recompute them. The resolution must match exactly. Buffers are borrowed and must stay immutable.

### Python

`StructureWidget.to_html(snapshot=...)` replaces the exported grids only. The widget supplies the structure and initial settings. For slice or split mode, include a plane for the active field (the first field by default). This example saves the central (001) plane of a finite field.

```py
import numpy as np
from matterviz.interop import make_structure
from matterviz.widgets import StructureWidget

cell = np.eye(3) * 4
structure = make_structure(cell, ["Si"], [[0.5, 0.5, 0.5]])
field = dict(
    id="density", dims=[64] * 3, lattice=cell, origin=[0, 0, 0], periodic=False,
    units=None, data_range=dict(min=0, max=1, abs_max=1, mean=0.5),
)
plane = dict(
    volume_id="density", plane=dict(point=[0, 0, 2], normal=[0, 0, 1]),
    resolution=[32, 32], data=np.linspace(0, 1, 1024).reshape(32, 32),
)
widget = StructureWidget(structure, display_mode="split", slice_settings={"resolution": 32})
widget.to_html("slice.html", inline=True, snapshot={"volumes": [field], "slices": [plane]})
```

For a surface, pass `surfaces` with the fields in the TypeScript example, using NumPy arrays for xyz positions, normals, triangle indices and optional per-vertex color values. Use `window=None` for an uncropped finite field.

Set one `isosurface_settings.layers` entry per saved level with its `color_volume_id`. Hide extras with `visible=False` and switch them with **Show surface**. This works even for levels between slider steps. Snapshots use the original cell and skip symmetry analysis so interaction stays offline. Use `esm_url` instead of `inline=True` to share a hosted bundle across pages.
