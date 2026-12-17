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
