# Slice a volume over HTTP

Run this from the Matterviz checkout with Node 24.2+ to serve the first field of a cube or CHGCAR file on loopback. The server parses and refines the grid once and caches one reply.

```sh
pnpm package:dist
node examples/remote-volume/server.ts src/site/isosurfaces/large-grid-CHGCAR.gz
```

In a second terminal run `pnpm exec vp dev`, open [the isosurface demo](http://localhost:3000/structure/isosurface) and expand **Connect to the local Node slice server** under **Remote volumes**. The server allows this origin only. Closing the disclosure cancels pending requests.

The [client](./client.ts) returns `volumetric_data` and `volume_provider` for `<Structure display_mode="slice">`. Each request sends the field ID, Cartesian plane and pixel dimensions. The [server](./server.ts) repeats them in the `Slice` header and sends native-endian Float32 values in the body, at most 4 MiB at 1024 × 1024. Use the default Float64 precision on both ends for values Float32 would round to zero.

Aborting a request stops the fetch, but sampling already running on the server finishes. The example assumes a trusted local machine and matching byte order.
