import { create_surface_requests } from '#lib/isosurface/requests.ts'
import type { IsosurfaceResult } from '#lib/isosurface/types.ts'
import { expect, test, vi } from 'vite-plus/test'
import { empty_mesh } from '../test-fixtures.ts'

function setup() {
  const refresh = vi.fn()
  const fail = vi.fn()
  return { refresh, fail, jobs: create_surface_requests(refresh, fail) }
}

test(`the cache holds only requested or displayed levels, including empty results`, async () => {
  const { refresh, fail, jobs } = setup()
  await jobs.run(`spin`, [`positive`, `negative`], () => [empty_mesh, empty_mesh])
  expect(refresh).not.toHaveBeenCalled()
  jobs.retain(new Set([`positive`]), [`negative`])
  expect(jobs.results.size).toBe(2)
  jobs.retain(new Set(), [`negative`])
  expect([...jobs.results]).toEqual([[`negative`, empty_mesh]])
  jobs.retain(new Set(), [])
  expect(jobs.results.size).toBe(0)
  expect(fail).not.toHaveBeenCalled()
})

test(`a late result cannot overwrite or cancel a replacement with the same key`, async () => {
  const { refresh, fail, jobs } = setup()
  const old = Promise.withResolvers<IsosurfaceResult[]>()
  const run = vi.fn(() => old.promise)
  const first = jobs.run(`spin`, [`spin`], run)
  await jobs.run(`spin`, [`spin`], run)
  expect(run).toHaveBeenCalledOnce()
  jobs.retain(new Set(), [])
  const next = Promise.withResolvers<IsosurfaceResult[]>()
  const replacement = jobs.run(`spin`, [`spin`], () => next.promise)
  old.reject(new Error(`late failure`))
  await first
  expect(jobs.busy).toBe(true)
  expect(fail).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
  next.resolve([empty_mesh])
  await replacement
  expect(jobs.busy).toBe(false)
  expect(refresh).toHaveBeenCalledOnce()
  expect(jobs.results.get(`spin`)).toBe(empty_mesh)
})

test(`a bad batch reports one failure and does not block unrelated replies`, async () => {
  const { refresh, fail, jobs } = setup()
  await Promise.all([
    jobs.run(`spin`, [`a`, `b`], async () => [empty_mesh]),
    jobs.run(`c`, [`c`], async () => [empty_mesh]),
  ])
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.any(RangeError))
  expect(refresh).toHaveBeenCalledOnce()
  expect([...jobs.results]).toEqual([
    [`a`, null],
    [`b`, null],
    [`c`, empty_mesh],
  ])
})
