// ZIP container (PKWARE APPNOTE) over the platform's gzip streams: a gzip member is a raw
// deflate stream framed by a 10-byte header and the CRC-32 + size that ZIP stores, so the
// platform computes the checksum on write and verifies it and the size on read.
// Single-disk archives only: no ZIP64, encryption or spanned archives (all rejected).

const [LOCAL_SIG, CENTRAL_SIG, END_SIG] = [0x04034b50, 0x02014b50, 0x06054b50]
const ZIP32_MAX = 0xffffffff
// gzip magic, deflate, no flags, no mtime, no extra flags, unknown OS
const GZIP_HEADER = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff])

export type ZipEntry = { name: string; stream: () => Promise<ReadableStream<Uint8Array>> }

const view_of = async (blob: Blob) => new DataView(await blob.arrayBuffer())

// Entries of the archive `blob`, read from its central directory (authoritative over local
// headers, which streamed writers leave sizeless). Only the directory is read up front: an
// entry streams out of a slice of `blob` when asked, deflated ones checked against the
// directory's CRC-32 and size. Callers still bound what a stream yields.
export async function read_zip(blob: Blob): Promise<ZipEntry[]> {
  // the end record is the last 22 bytes plus a comment of up to 65535, whose declared length
  // tells it from a signature inside the comment
  const tail_start = Math.max(0, blob.size - 22 - 0xffff)
  const tail = await view_of(blob.slice(tail_start))
  const end_u16 = (end: number, field: number) => tail.getUint16(end + field, true)
  let end = tail.byteLength - 22
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== END_SIG || end + 22 + end_u16(end, 20) !== tail.byteLength)
  )
    end--
  if (end < 0) throw new Error(`no ZIP end of central directory record`)
  const count = end_u16(end, 10)
  const [dir_size, dir_start] = [12, 16].map((field) => tail.getUint32(end + field, true))
  if (count === 0xffff || dir_start === ZIP32_MAX)
    throw new Error(`ZIP64 archives are not supported`)
  if (end_u16(end, 4) !== 0 || end_u16(end, 6) !== 0 || end_u16(end, 8) !== count)
    throw new Error(`multi-disk ZIP archives are not supported`)
  if (dir_start + dir_size > tail_start + end) throw new Error(`corrupt ZIP central directory`)
  const dir_blob = blob.slice(dir_start, dir_start + dir_size)
  const dir = await view_of(dir_blob)
  const decoder = new TextDecoder()
  let offset = 0
  return Array.from({ length: count }, () => {
    const entry = offset
    const u16 = (field: number) => dir.getUint16(entry + field, true)
    const u32 = (field: number) => dir.getUint32(entry + field, true)
    if (entry + 46 > dir.byteLength || u32(0) !== CENTRAL_SIG)
      throw new Error(`corrupt ZIP central directory`)
    offset += 46 + u16(28) + u16(30) + u16(32)
    if (offset > dir.byteLength) throw new Error(`corrupt ZIP central directory`)
    const name = decoder.decode(new Uint8Array(dir.buffer, entry + 46, u16(28)))
    const [flags, method, packed_size, size, header] = [
      u16(8),
      u16(10),
      u32(20),
      u32(24),
      u32(42),
    ]
    const stream = async () => {
      if (flags & 1) throw new Error(`${name}: encrypted ZIP entries are not supported`)
      if (size === ZIP32_MAX || packed_size === ZIP32_MAX)
        throw new Error(`${name}: ZIP64 entries are not supported`)
      if (method !== 0 && method !== 8)
        throw new Error(`${name}: ZIP compression method ${method} is not supported`)
      const local = await view_of(blob.slice(header, Math.min(header + 30, dir_start)))
      if (local.byteLength < 30 || local.getUint32(0, true) !== LOCAL_SIG)
        throw new Error(`${name}: corrupt ZIP local header`)
      const start = header + 30 + local.getUint16(26, true) + local.getUint16(28, true)
      if (start + packed_size > dir_start) throw new Error(`${name}: truncated ZIP entry`)
      const packed = blob.slice(start, start + packed_size)
      if (method === 8) {
        // the directory's CRC-32 (bytes 16-20) and size (24-28) as the gzip trailer
        const trailer = [
          dir_blob.slice(entry + 16, entry + 20),
          dir_blob.slice(entry + 24, entry + 28),
        ]
        return new Blob([GZIP_HEADER, packed, ...trailer])
          .stream()
          .pipeThrough(new DecompressionStream(`gzip`))
      }
      if (packed_size !== size)
        throw new Error(`${name}: stored ZIP entry of ${packed_size} bytes declares ${size}`)
      return packed.stream()
    }
    return { name, stream }
  })
}

// Little-endian [value, byte width] fields as one header
const fields = (...values: [number, 2 | 4][]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(values.reduce((sum, [, width]) => sum + width, 0))
  const view = new DataView(out.buffer)
  let offset = 0
  for (const [value, width] of values) {
    if (width === 2) view.setUint16(offset, value, true)
    else view.setUint32(offset, value, true)
    offset += width
  }
  return out
}

// A deflated archive of `files` (name to bytes), names flagged UTF-8, stamped with the
// current local time
export async function create_zip(files: Record<string, Uint8Array>): Promise<Blob> {
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  // version 2.0, UTF-8 names, deflate, time, date
  const shared = fields([20, 2], [0x800, 2], [8, 2], [time, 2], [date, 2])
  const encoder = new TextEncoder()
  // all files compress concurrently, each as a gzip member: 10-byte header, the raw deflate
  // stream, then CRC-32 and size (both little-endian, as ZIP stores them)
  const entries = await Promise.all(
    Object.entries(files).map(async ([name, data]) => {
      const compressed = new Blob([data as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(new CompressionStream(`gzip`))
      const gzip = new Uint8Array(await new Response(compressed).arrayBuffer())
      if (gzip[3] !== 0) throw new Error(`${name}: gzip member has optional header fields`)
      const [packed, crc] = [gzip.subarray(10, -8), gzip.subarray(-8, -4)]
      return { name_bytes: encoder.encode(name), size: data.length, packed, crc }
    }),
  )
  const [local, central]: BlobPart[][] = [[], []]
  let offset = 0
  for (const { name_bytes, size, packed, crc } of entries) {
    // sizes, name length, no extra field
    const sizes = fields([packed.length, 4], [size, 4], [name_bytes.length, 2], [0, 2])
    local.push(fields([LOCAL_SIG, 4]), shared, crc, sizes, name_bytes, packed)
    // made by 2.0, then no comment, disk 0, no attributes and the local header's offset
    const tail = fields([0, 2], [0, 2], [0, 2], [0, 4], [offset, 4])
    central.push(fields([CENTRAL_SIG, 4], [20, 2]), shared, crc, sizes, tail, name_bytes)
    offset += 30 + name_bytes.length + packed.length
  }
  const { length: count } = entries
  const central_size = new Blob(central).size
  if (
    count > 0xfffe ||
    offset + central_size >= ZIP32_MAX ||
    entries.some(({ size }) => size >= ZIP32_MAX)
  )
    throw new Error(`ZIP of ${count} files and ${offset} bytes needs ZIP64 (not supported)`)
  const [num, zero]: [number, 2][] = [
    [count, 2],
    [0, 2],
  ]
  const end = fields([END_SIG, 4], zero, zero, num, num, [central_size, 4], [offset, 4], zero)
  return new Blob([...local, ...central, end], { type: `application/zip` })
}
