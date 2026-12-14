import { create_zip } from '#lib/io/zip.ts'
import { crc32, inflateRawSync } from 'node:zlib'
import { expect, test, vi } from 'vite-plus/test'

// The fields other readers check, decoded from the bytes rather than read back through read_zip
test(`create_zip writes matching local and central headers with CRC-32, sizes, UTF-8 flag and DOS time`, async () => {
  const encoder = new TextEncoder()
  const files = {
    'a.cif': encoder.encode(`data_a\n`.repeat(100)),
    'dir/Å é.txt': encoder.encode(`héllo`),
    empty: new Uint8Array(),
  }
  vi.useFakeTimers({ toFake: [`Date`] })
  vi.setSystemTime(new Date(2026, 11, 14, 13, 45, 58))
  const zip = new Uint8Array(await (await create_zip(files)).arrayBuffer())
  vi.useRealTimers()
  const view = new DataView(zip.buffer)
  const [u16, u32] = [
    (at: number) => view.getUint16(at, true),
    (at: number) => view.getUint32(at, true),
  ]
  const end = zip.length - 22
  expect([u32(end), u16(end + 8), u16(end + 10)]).toEqual([0x06054b50, 3, 3])
  let central = u32(end + 16)
  for (const [name, data] of Object.entries(files)) {
    const local = u32(central + 42)
    expect([u32(local), u32(central)]).toEqual([0x04034b50, 0x02014b50])
    // flags, method, time, date, CRC-32 and both sizes: one 20-byte run in both headers
    expect(zip.subarray(local + 6, local + 26)).toEqual(
      zip.subarray(central + 8, central + 28),
    )
    const [flags, method, time, date] = [6, 8, 10, 12].map((field) => u16(local + field))
    expect([flags, method]).toEqual([0x800, 8])
    const dos_time = [
      date >> 9,
      (date >> 5) & 15,
      date & 31,
      time >> 11,
      (time >> 5) & 63,
      time & 31,
    ]
    expect(dos_time).toEqual([2026 - 1980, 12, 14, 13, 45, 58 / 2])
    expect([u32(local + 14), u32(local + 22)]).toEqual([crc32(data), data.length])
    const name_end = local + 30 + u16(local + 26)
    expect(new TextDecoder().decode(zip.subarray(local + 30, name_end))).toBe(name)
    const start = name_end + u16(local + 28)
    const packed = zip.subarray(start, start + u32(local + 18))
    expect(new Uint8Array(inflateRawSync(packed))).toEqual(data)
    central += 46 + u16(central + 28) + u16(central + 30) + u16(central + 32)
  }
  expect(central).toBe(end)
})
