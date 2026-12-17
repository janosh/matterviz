# Slice a volume over HTTP

Run this from the Matterviz checkout with Node 24.2+ to serve the first field of a cube or CHGCAR file on loopback. The server parses and refines the grid once and caches one reply.

```sh
pnpm package:dist
node examples/remote-volume/server.ts src/site/isosurfaces/large-grid-CHGCAR.gz
```

In a second terminal run `pnpm exec vp dev`, open [the isosurface demo](http://localhost:3000/structure/isosurface) and expand **Connect to the local Node slice server** under **Remote volumes**. The server allows this origin only. Closing the disclosure cancels pending requests.

The [client](./client.ts) returns `volumetric_data` and `slice_provider` for `<Structure display_mode="slice">`. The [server](./server.ts) uses Float32 to limit transfer size to 4 MiB at 1024 × 1024. For scientific data that needs the full range of the original values, use the default Float64 precision on the server and read a Float64Array on the client.

Each request sends the field ID, Cartesian plane and pixel dimensions. The response carries their identity in the `Slice` header and a native-endian Float32 buffer in the body. The viewer reconstructs the mask and range. Aborting a request stops the fetch, though synchronous sampling already running on the server finishes. This example assumes a trusted local machine and matching byte order.
