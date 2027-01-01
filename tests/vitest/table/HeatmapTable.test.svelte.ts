import type {
  CellSnippetArgs,
  IndexedRows,
  RowData,
  RowId,
  SummaryStat,
} from 'svelte-widgets/table'
import type { ShowControlsProp } from '#lib/controls.ts'
import type { ColumnPrefs, Column } from '#lib/table/index.ts'
import HeatmapTable from '#lib/table/HeatmapTable.svelte'
import type { Component, ComponentProps } from 'svelte'
import { createRawSnippet, flushSync, tick } from 'svelte'
import { assert, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vite-plus/test'
import { bind_props, doc_query, fire, mount_in_test } from '../setup.ts'

// vp lint sees .svelte imports as nongeneric; specialize only row-dependent props for mount.
type TableProps<Row extends object = RowData> = Omit<
  ComponentProps<typeof HeatmapTable>,
  `data` | `columns` | `cell` | `row_key` | `on_row_click` | `on_row_double_click`
> & {
  data: Row[] | IndexedRows<Row>
  columns?: Column<Row>[]
  cell?: Column<Row>[`cell`]
  row_key?: Extract<keyof Row, string> | ((row: Row) => RowId)
  on_row_click?: (event: MouseEvent | KeyboardEvent, row: Row) => void
  on_row_double_click?: (event: MouseEvent, row: Row) => void
}
const mount_table = (props: TableProps) =>
  mount_in_test(HeatmapTable as Component<TableProps>, props)

const plain_columns = (...labels: string[]): Column[] =>
  labels.map((label) => ({ id: label, label }))
const value_rows = (values: readonly RowData[string][]): RowData[] =>
  values.map((value, idx) => ({ Name: String.fromCharCode(65 + idx), Value: value }))

// Whitespace-collapsed text of every element matching the selector
const texts = (selector: string): (string | undefined)[] =>
  [...document.querySelectorAll(selector)].map((elem) =>
    elem.textContent?.replaceAll(/\s+/g, ` `).trim(),
  )
const column_cells = (label: string) => document.querySelectorAll(`td[data-col="${label}"]`)
const col_values = (label: string) =>
  Array.from(column_cells(label), (cell) => cell.textContent?.trim())
const column_styles = (label: string) =>
  Array.from(column_cells(label), (cell) => cell.getAttribute(`style`) ?? ``)
const has_fill = (style: string) => style.includes(`--cell-bg:`)

const cell_at = (row_idx: number, col_idx: number): HTMLTableCellElement =>
  doc_query(`td[data-row-idx="${row_idx}"][data-col-idx="${col_idx}"]`, HTMLTableCellElement)

const fill = (row_idx: number, col_idx: number) =>
  cell_at(row_idx, col_idx).style.getPropertyValue(`--cell-bg`)

// Call before mounting, so the debounce wait below costs no wall clock
const fake_search_timers = () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
}
// A non-empty search_query is debounced 150 ms before it reaches the filter (clearing is not)
const settle_search = async (state: { search_query: string }, query: string) => {
  state.search_query = query
  flushSync() // let the debounce effect schedule its timer before advancing
  await vi.advanceTimersByTimeAsync(150)
  await tick()
}

describe(`HeatmapTable`, () => {
  it(`accepts named row interfaces with typed keys and cell callbacks`, async () => {
    interface Measurement {
      id: number
      score: number
    }
    const cell = createRawSnippet((args: () => CellSnippetArgs<Measurement>) => ({
      render: () => {
        expectTypeOf(args().row).toEqualTypeOf<Measurement>()
        return `<span>${args().row.score}</span>`
      },
    }))
    expectTypeOf<Column<Measurement>[`key`]>().toEqualTypeOf<`id` | `score` | undefined>()
    expectTypeOf<{ id: `missing_score`; label: `Score` }>().not.toExtend<Column<Measurement>>()
    expectTypeOf<{ id: `display`; key: `score`; label: `Score` }>().toExtend<
      Column<Measurement>
    >()
    const columns: Column<Measurement>[] = [
      { id: `value`, key: `score`, label: `Score`, cell },
    ]
    const data: Measurement[] = [{ id: 1, score: 42 }]
    mount_in_test(HeatmapTable as Component<TableProps<Measurement>>, {
      data,
      columns,
      row_key: `id`,
    })
    await tick()
    expect(col_values(`Score`)).toStrictEqual([`42`])
  })

  const sample_data = [
    { Model: `Model A`, Score: 0.95, Value: 100 },
    { Model: `Model B`, Score: 0.85, Value: 200 },
    { Model: `Model C`, Score: 0.75, Value: 300 },
  ]

  const sample_columns: Column[] = [
    { id: `Model`, label: `Model`, pin: `left` },
    { id: `Score`, label: `Score`, better: `higher`, format: `.2f` },
    { id: `Value`, label: `Value`, better: `lower` },
  ]

  const mount_sample = (props: Partial<TableProps> = {}) =>
    mount_table(bind_props({ data: sample_data, columns: sample_columns }, props))

  const heatmap_col: Column = {
    id: `Value`,
    label: `Value`,
    color_scale: `interpolateViridis`,
  }

  const click = async (element: HTMLElement | null | undefined) => {
    assert(element)
    element.click()
    await tick()
  }
  const open_controls = () => click(doc_query(`.control-pane-toggle`, HTMLButtonElement))
  const open_export_menu = () => click(doc_query(`button.export-toggle`))

  it.each([false, true])(
    `renders table structure, hidden columns and row numbers=%s`,
    (show_row_numbers) => {
      const columns = [...sample_columns, { id: `Hidden`, label: `Hidden`, visible: false }]
      const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
      mount_sample({ columns, show_row_numbers })
      flushSync() // only the column whose key is in no row warns (it would render all n/a)
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `DataTable column Hidden: key Hidden is in no row`,
      )
      const model_cols = [`Model`, `Score`, `Value`]
      expect(texts(`th`)).toStrictEqual(show_row_numbers ? [`#`, ...model_cols] : model_cols)
      expect(document.querySelectorAll(`tbody tr`)).toHaveLength(3)
      expect(document.querySelector(`tbody tr[tabindex]`)).toBeNull() // no on_row_click
      expect(document.querySelectorAll(`td[data-col="Hidden"]`)).toHaveLength(0)
      expect(texts(`td.row-num-col`)).toStrictEqual(show_row_numbers ? [`1`, `2`, `3`] : [])
      expect(document.querySelector(`tfoot`)).toBeNull() // no footer snippet -> no tfoot
      expect(document.querySelector(`.empty-row`)).toBeNull() // data present -> no empty row
      expect(document.querySelector(`.control-pane-toggle`)).toBeNull()
      // export is on by default, like the charts
      expect(document.querySelector(`button.export-toggle`)).not.toBeNull()
      expect(document.querySelector(`.sort-hint`)).toBeNull()
    },
  )

  describe(`Sorting and Data Updates`, () => {
    // Svelte already skips DOM writes of unchanged values, so beyond node identity and DOM
    // mutations this counts each column's td attribute-effect runs through a `label` getter
    // (every td reads it for data-col): stable column views keep other columns' cells idle.
    it(`updates one cell in place, repainting its column only when the color range moves`, () => {
      const label_reads: Record<string, number> = {}
      type Extra = Pick<Column, `better` | `color_scale` | `highlight_best`>
      const counted = (id: string, label: string, extra: Extra = {}): Column => ({
        id,
        ...extra,
        get label() {
          label_reads[id] = (label_reads[id] ?? 0) + 1
          return label
        },
      })
      const columns = [
        counted(`name`, `Name`),
        counted(`count`, `Count`, { color_scale: null }),
        counted(`energy`, `Energy`, { better: `higher`, highlight_best: true }),
        counted(`phase`, `Phase`),
      ]
      const phases = [`solid`, `liquid`, `gas`]
      let data = $state.raw(
        Array.from({ length: 20 }, (_, idx) => ({
          name: `row ${idx}`,
          count: idx * 3,
          energy: idx / 4,
          phase: phases[idx % 3],
        })),
      )
      mount_table({
        get data() {
          return data
        },
        columns,
        row_key: `name`,
      })
      flushSync()
      const tbody = doc_query(`tbody`)
      const nodes = () => [...tbody.querySelectorAll(`tr, td`)]
      const initial_nodes = nodes()
      expect(initial_nodes).toHaveLength(20 * 5)
      const energy_styles = () =>
        Array.from({ length: 20 }, (_, idx) => cell_at(idx, 2).style.cssText)
      const initial_styles = energy_styles()
      const best_row = () => doc_query(`td.best-cell`).dataset.rowIdx
      expect(best_row()).toBe(`19`)
      const observer = new MutationObserver(() => {})
      observer.observe(tbody, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      })
      onTestFinished(() => observer.disconnect())
      // Replaces one row object, returning the cells whose DOM changed
      const update_energy = (row_idx: number, energy: number): HTMLElement[] => {
        for (const id of Object.keys(label_reads)) label_reads[id] = 0
        data = data.with(row_idx, { ...data[row_idx], energy })
        flushSync()
        // a mutated row or tbody maps to itself, failing the column checks below
        const targets = observer.takeRecords().map(({ target }) => {
          const element = target instanceof HTMLElement ? target : target.parentElement
          return element?.closest(`td`) ?? element
        })
        return [...new Set(targets)].filter((node) => node != null)
      }

      // A new maximum moves the color range: the whole Energy column repaints, nothing else
      const repainted = update_energy(7, 99)
      expect(label_reads).toStrictEqual({ name: 0, count: 0, energy: 20, phase: 0 })
      expect(cell_at(7, 2).textContent?.trim()).toBe(`99`)
      expect(repainted.every((cell) => cell.dataset.col === `Energy`)).toBe(true)
      expect(repainted).toContain(cell_at(7, 2))
      expect(repainted).toContain(cell_at(19, 2))
      expect(best_row()).toBe(`7`)

      // An edit inside the range keeps the column's color function: one cell re-runs
      const edited = update_energy(3, 0.8)
      expect(label_reads).toStrictEqual({ name: 0, count: 0, energy: 1, phase: 0 })
      expect(edited).toHaveLength(1)
      expect(edited[0]).toBe(cell_at(3, 2))
      expect(cell_at(3, 2).textContent?.trim()).toBe(`0.8`)

      // Restoring the old maximum restores every other cell's color
      update_energy(7, 7 / 4)
      update_energy(3, 3 / 4)
      expect(energy_styles()).toStrictEqual(initial_styles)
      expect(best_row()).toBe(`19`)
      const current = nodes()
      expect(current).toHaveLength(initial_nodes.length)
      expect(current.every((node, idx) => node === initial_nodes[idx])).toBe(true)
    })

    // Uncertainty strings sort and colour by their primary value (parse_numeric_val covers the
    // notations one by one in index.test.ts; this checks the table wires sorting through it)
    it(`sorts and colours cells with mixed uncertainty notation by the primary value`, async () => {
      const input = [`1.5 ± 0.2`, `0.8`, `2.3(5)`, `-1.0 +- 0.1`, `5.0e-4 ± 1e-4`]
      mount_table({
        data: value_rows(input),
        columns: [...plain_columns(`Name`), { ...heatmap_col, better: `lower` }],
      })
      const styles = column_styles(`Value`)
      expect(styles.every(has_fill)).toBe(true)
      expect(new Set(styles).size).toBe(input.length)
      await click(document.querySelectorAll(`th`)[1])
      const sorted = [`-1.0 +- 0.1`, `5.0e-4 ± 1e-4`, `0.8`, `1.5 ± 0.2`, `2.3(5)`]
      expect(col_values(`Value`)).toStrictEqual(sorted)
    })

    // Per-cell guard: only numeric cells get --cell-bg, strings never do. Negatives must still
    // enter the linear scale domain rather than be filtered as invalid.
    it.each<[string, RowData[string][], boolean[], Partial<TableProps>?]>([
      [`non-numeric strings`, [`hello`, `world`], [false, false]],
      [`mixed values`, [10, `not a number`, 100], [true, false, true]],
      [`negative values`, [-100, 0, 100], [true, true, true]],
      [`show_heatmap=false`, [0, 50, 100], [false, false, false], { show_heatmap: false }],
      [
        `column preferences disabling the color scale`,
        [0, 50, 100],
        [false, false, false],
        { column_prefs: { Value: { color_scale: null } } },
      ],
    ])(`colors only numeric heatmap cells with %s`, (_desc, values, colored, props) => {
      mount_table({
        data: value_rows(values),
        columns: [...plain_columns(`Name`), heatmap_col],
        ...props,
      })
      expect(column_styles(`Value`).map(has_fill)).toStrictEqual(colored)
    })
  })

  // also: rows stripe by index by default (DataTable's `striped`, right under virtualization)
  it.each([undefined, false])(
    `formats numbers with column format strings (striped=%s)`,
    (striped) => {
      mount_table({
        data: [{ Num: 0.123 }, { Num: 1.234 }],
        columns: [{ id: `Num`, label: `Num`, format: `.1%` }],
        ...(striped === undefined ? {} : { striped }),
      })
      expect(col_values(`Num`)).toStrictEqual([`12.3%`, `123.4%`])
      const rows = [...document.querySelectorAll(`tbody tr[data-row-idx]`)]
      expect(rows.map((row) => row.classList.contains(`stripe`))).toStrictEqual(
        striped === false ? [false, false] : [true, false],
      )
    },
  )

  it.each([
    [`white`, `black`],
    [`black`, `white`],
  ])(`maps scale types and contrasts opacity over a %s page`, async (page_bg, text_color) => {
    const log_column = (
      label: string,
      scheme: `interpolateViridis` | `interpolatePlasma`,
    ): Column => ({ id: label, label, better: `higher`, color_scale: { scheme, type: `log` } })
    const columns: Column[] = [
      { ...heatmap_col, id: `Linear`, label: `Linear`, better: `higher` },
      log_column(`Log`, `interpolateViridis`),
      // A scheme picked in the controls keeps the column's log type.
      log_column(`Picked`, `interpolatePlasma`),
    ]
    const data = [0, 10, 100, 1000].map((val) => ({ Linear: val, Log: val, Picked: val }))

    // a faint wash so the page shows through: viridis' dark purple at 50% would be a
    // mid-tone that takes white text over either page
    mount_table({
      data,
      columns,
      heatmap_opacity: 0.2,
      style: `--page-bg: ${page_bg}`,
      column_prefs: { Picked: { color_scale: `interpolateViridis` } },
    })
    await tick()

    const [linear_styles, log_styles, picked_styles] = columns.map(({ label }) =>
      column_styles(label),
    )
    expect(picked_styles).toStrictEqual(log_styles)

    // Both scale types color every cell, including zero, but map positive values differently
    expect([...linear_styles, ...log_styles].every(has_fill)).toBe(true)
    expect(linear_styles).not.toStrictEqual(log_styles)
    expect(cell_at(0, 0).style.color).toBe(text_color)
  })

  it(`falls back to the page surface for a translucent backdrop override`, async () => {
    mount_table({
      data: [{ Value: 0 }],
      columns: [heatmap_col],
      heatmap_opacity: 0.5,
      backdrop: `rgba(255, 255, 255, 0.5)`,
      style: `--page-bg: black`,
    })
    await tick()
    expect(cell_at(0, 0).style.color).toBe(`white`)
  })

  it(`prevents HTML strings from being used as data-sort-value attributes`, async () => {
    const html_data = [
      {
        HTML: `<span data-sort-value="100" title="This is a tooltip">100 units</span>`,
        Complex: `<span data-sort-value="3373529" title="Complex tooltip with multiple lines&#013;• Line item 1&#013;• Line item 2">3.37M <small>(details)</small> (<a href="https://example.com">Link</a>)</span>`,
      },
    ]
    mount_table({ data: html_data, columns: plain_columns(`HTML`, `Complex`) })
    expect(doc_query(`td[data-col="HTML"] span`).hasAttribute(`data-sort-value`)).toBe(false)
    await tick()

    for (const [col, sort_value, title] of [
      [`HTML`, `100`, `This is a tooltip`],
      [`Complex`, `3373529`, `Complex tooltip`],
    ]) {
      const cell = document.querySelector(`td[data-col="${col}"]`)
      // HTML renders inside the cell, but the raw HTML string must not leak
      // into the td's own data-sort-value attribute
      expect(cell?.innerHTML).toContain(`<span data-sort-value="${sort_value}"`)
      expect(cell?.getAttribute(`data-sort-value`)).toBeNull()
      expect(cell?.querySelector(`span[title]`)?.getAttribute(`title`)).toContain(title)
    }
  })

  // DataTable applies root, density, column and row styles; HeatmapTable merges the host's
  // style with its fill-opacity and selection-badge variables
  it(`merges the host style with the heatmap's table variables`, () => {
    mount_sample({ style: `color: red`, heatmap_opacity: 0.4 })
    const root_style = doc_query(`.table-container`).getAttribute(`style`) ?? ``
    expect(root_style).toContain(`color: red`)
    expect(root_style).toContain(`--table-fill-opacity: 40%`)
    expect(root_style).toMatch(/--table-badge-color: (?:black|white)/)
  })

  it(`renders, sorts, and colors plainly keyed grouped columns`, async () => {
    const columns: Column[] = [
      { id: `Name`, label: `Name` },
      {
        id: `Mass (Physical)`,
        key: `Mass`,
        label: `Mass`,
        group: `Physical`,
        color_scale: `interpolateViridis`,
      },
      { id: `Charge (Physical)`, key: `Charge`, label: `Charge`, group: `Physical` },
    ]
    mount_table({
      data: [
        { Name: `O`, Mass: 16, Charge: -2 },
        { Name: `Fe`, Mass: 55.85, Charge: 3 },
      ],
      columns,
    })

    expect(col_values(`Mass`)).toStrictEqual([`16`, `55.9`])
    expect(col_values(`Charge`)).toStrictEqual([`−2`, `3`])
    expect(document.body.textContent).not.toContain(`n/a`)
    await click(document.querySelectorAll<HTMLElement>(`thead tr:last-child th`)[1])
    expect(col_values(`Name`)).toStrictEqual([`Fe`, `O`])
    for (const cell of document.querySelectorAll(`td[data-col="Mass"]`))
      expect(cell.getAttribute(`style`)).toContain(`--cell-bg:`)
  })

  describe(`Filtering, summaries and per-column state`, () => {
    const metrics = plain_columns(`Model`, `Score`, `Tier`)
    const metric_rows = [
      { Model: `A`, Score: 10, Tier: `alpha` },
      { Model: `B`, Score: 20, Tier: `beta` },
      { Model: `C`, Score: 30, Tier: `alpha` },
    ]

    it(`normalizes columns independently and enables median summaries on demand`, async () => {
      const values = [...Array.from({ length: 20 }, (_, idx) => idx * 5), 10_000]
      const props = $state({
        data: values.map((value, idx) => ({
          Name: `row_${idx}`,
          Quantile: value,
          Linear: value,
        })),
        columns: [
          { id: `Name`, label: `Name` },
          { id: `Quantile`, label: `Quantile`, normalize: `quantile` },
          { id: `Linear`, label: `Linear` },
        ] as Column[],
        summary: [] as SummaryStat[],
      })
      mount_table(props)
      expect(fill(19, 1)).toBe(fill(20, 1)) // 95 and the outlier saturate above q95
      expect(fill(19, 2)).not.toBe(fill(20, 2)) // minmax keeps the full domain
      props.columns[1].normalize = `minmax`
      props.summary = [`median`]
      await tick()
      expect(fill(19, 1)).toBe(fill(19, 2))
      expect(
        [...document.querySelectorAll(`tfoot .summary-row td`)].map((cell) =>
          cell.textContent?.trim(),
        ),
      ).toStrictEqual([`median`, `50`, `50`])
      // A later column widens the shared domain of columns already processed.
      props.columns[1].domain_group = `values`
      props.columns[2].domain_group = `values`
      props.data[19].Linear = 10_000
      props.data[20].Linear = 20_000
      await tick()
      expect(fill(20, 1)).toBe(fill(19, 2))
      expect(fill(20, 1)).not.toBe(fill(20, 2))
    })

    // column_prefs holds widths and colors as well as filters, so a resize must not look
    // like a filter change — that re-filtered every row and wiped the cell selection.
    it(`updates preferences without rescanning offscreen rows or clearing selection`, async () => {
      let offscreen_reads = 0
      const props = $state({
        data: [
          ...metric_rows,
          {
            Model: `D`,
            get Score() {
              offscreen_reads++
              return 40
            },
          },
        ],
        columns: metrics.map((col) => ({ ...col, highlight_best: true })),
        pagination: { page_size: 3 },
        summary: true,
        column_prefs: {} satisfies Record<string, ColumnPrefs>,
      })
      mount_table(props)
      await tick()
      const cell = document.querySelector(
        `td[data-row-idx="1"][data-col-idx="1"]`,
      ) as HTMLElement
      await fire(cell, new PointerEvent(`pointerdown`, { bubbles: true, button: 0 }))
      expect(document.querySelectorAll(`td.cell-selected`)).toHaveLength(1)

      offscreen_reads = 0
      props.column_prefs = { Score: { width: 180 } } // a resize, not a filter
      await tick()
      expect(document.querySelectorAll(`td.cell-selected`)).toHaveLength(1)
      expect(cell.style.width).toBe(`180px`)
      props.column_prefs = {
        Score: { width: 180, better: `lower`, color_scale: `interpolatePlasma` },
      }
      await tick()
      expect(offscreen_reads).toBe(0)
      expect(document.querySelectorAll(`td.cell-selected`)).toHaveLength(1)
      expect(
        document.querySelector(`td.best-cell[data-col="Score"]`)?.textContent?.trim(),
      ).toBe(`10`)
      expect(document.querySelector(`tfoot td:nth-child(2)`)?.textContent?.trim()).toBe(`25`)
      props.data[3] = { Model: `D`, Score: 80 }
      await tick()
      expect(document.querySelector(`tfoot td:nth-child(2)`)?.textContent?.trim()).toBe(`35`)
    })
  })

  describe(`Export`, () => {
    const download_labels = () =>
      [...document.querySelectorAll(`.export-pane button[aria-label^="Download "]`)].map(
        (btn) => btn.getAttribute(`aria-label`)?.replace(`Download `, ``),
      )
    // DataTable's export pane (tested upstream), reached through the wrapper: images of the
    // table as shown come first, then its data
    it.each<[TableProps[`export_formats`], string[]]>([
      [[`csv`], [`CSV`]],
      [
        [`svg`, `md`],
        [`SVG`, `Markdown`],
      ],
      // by default every format, like the charts
      [undefined, [`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `TSV`, `JSON`, `Markdown`, `LaTeX`]],
    ])(`export_formats %j restricts the options to %j`, async (export_formats, labels) => {
      mount_sample({ export_formats })
      await open_export_menu()
      expect(download_labels()).toStrictEqual(labels)
      doc_query(`.table-container`).dispatchEvent(new MouseEvent(`mouseleave`))
      await tick()
      // an open pane keeps the hover toolbar visible
      expect(doc_query(`.control-buttons`).classList.contains(`force-visible`)).toBe(true)
    })
  })

  describe(`Controls Pane`, () => {
    // The wrapper fills DataTable's `controls` slot itself, so a host's `controls` snippet must
    // render inside it once, not resolve to the wrapper's own snippet and recurse
    it(`renders a host controls snippet once next to the export and settings toggles`, () => {
      const controls = createRawSnippet(() => ({
        render: () => `<button class="host-ctrl"></button>`,
      }))
      mount_sample({ export_formats: [`csv`], controls })
      const host_buttons = document.querySelectorAll(`.control-buttons .host-ctrl`)
      expect(host_buttons).toHaveLength(1)
      expect(document.querySelector(`.control-buttons button.export-toggle`)).not.toBeNull()
    })

    it(`uses a single row for controls mode and style`, async () => {
      const state = $state<{ show_controls: ShowControlsProp<`controls`> }>({
        show_controls: { mode: `always`, style: `opacity: 0.5` },
      })
      mount_table(
        bind_props({ data: sample_data, columns: [heatmap_col], search: true }, state),
      )
      const row = doc_query(`.control-buttons`)
      expect(row.classList.contains(`always-visible`)).toBe(true)
      expect(row.style.opacity).toBe(`0.5`)
      expect(doc_query(`.control-pane-toggle`).style.opacity).toBe(``)
      state.show_controls = `hover`
      await tick()
      expect(row.classList.contains(`hover-visible`)).toBe(true)
      state.show_controls = { hidden: [`controls`] }
      await tick()
      expect(row.querySelector(`.control-pane-toggle`)).toBeNull()
      expect(row.querySelectorAll(`button`).length).toBeGreaterThan(0)
      expect(row.isConnected).toBe(true)
      for (const show_controls of [false, `never`, { mode: `never` }] as const) {
        state.show_controls = show_controls
        await tick()
        expect(document.querySelector(`.control-buttons`)).toBeNull()
        expect(document.querySelectorAll(`tbody tr`)).toHaveLength(sample_data.length)
      }
    })

    // Settings authored at mount are reset by the playwright table-controls test; this covers
    // the same overrides arriving after mount
    // a better-only pref counts as a color setting, like a picked or disabled scheme
    it.each<ColumnPrefs>([{ color_scale: null }, { better: `lower` }])(
      `resets color and display settings changed after mount (%o)`,
      async (color_pref) => {
        const props = $state({
          data: sample_data,
          columns: [heatmap_col],
          column_prefs: {} satisfies Record<string, ColumnPrefs>,
          show_controls: true,
          show_heatmap: true,
          heatmap_opacity: 1,
          show_row_numbers: false,
        })
        mount_table(bind_props({}, props))
        await open_controls()
        props.column_prefs = { Value: { ...color_pref, width: 120 } }
        props.show_heatmap = false
        props.heatmap_opacity = 0.5
        props.show_row_numbers = true
        await tick()

        for (const section of [`heatmap`, `display`, `column colors`]) {
          const selector = `[aria-label="Reset ${section} to defaults"]`
          const reset = await vi.waitFor(() => doc_query(selector, HTMLButtonElement))
          await click(reset)
          expect(document.querySelector(selector)).toBeNull()
        }
        expect(props.show_heatmap).toBe(true)
        expect(props.heatmap_opacity).toBe(1)
        expect(document.querySelector(`.row-num-col`)).toBeNull()
        expect(props.column_prefs).toStrictEqual({ Value: { width: 120 } })
        expect(fill(0, 0)).not.toBe(``)
      },
    )

    it(`reuses the indexed rows parsed for colors when opening the pane`, async () => {
      const ids = Array.from({ length: 500 }, (_, idx) => idx)
      const row_at = vi.fn((idx: number) => ({ id: idx, late: idx < 499 ? null : 1 }))
      const state = $state({ data: { ids, row_at }, show_heatmap: true, controls_open: false })
      mount_table(bind_props({ row_key: `id`, show_controls: true, virtual: true }, state))
      expect(row_at).toHaveBeenCalledWith(499)
      row_at.mockClear()
      await open_controls()
      expect(document.querySelector('[aria-label="late color scheme"]')).not.toBeNull()
      expect(row_at).not.toHaveBeenCalled()
      state.controls_open = false
      state.show_heatmap = false
      await tick()
      row_at.mockClear()
      state.data = { ids, row_at }
      await tick()
      expect(row_at).toHaveBeenCalled()
      expect(row_at.mock.calls.length).toBeLessThan(200)
    })

    // Two ways the color control used to vanish from a column that still paints: gating the
    // list on "every value parses" dropped a mixed column, and gating it on column_stats
    // (derived from the FILTERED rows) dropped it mid-typing. A keystroke also re-parsed every
    // filtered cell for the column statistics (~290 ms at 50k x 30); cells now parse once.
    it(`keeps the color control for a mixed column the search empties of numbers`, async () => {
      fake_search_timers()
      const state = $state({
        search_query: ``,
        column_prefs: {} satisfies Record<string, ColumnPrefs>,
      })
      let [model_reads, cell_reads] = [0, 0]
      const data = [
        { Model: `alpha 1`, Score: 1 },
        { Model: `alpha 2`, Score: 2 },
        { Model: `beta`, Score: `N/A` },
      ].map(
        (row) =>
          new Proxy(row, {
            get: (target, key) => {
              if (key === `Model`) model_reads++
              if (key === `Model` || key === `Score`) cell_reads++
              return Reflect.get(target, key)
            },
          }),
      )
      const columns = plain_columns(`Model`, `Score`)
      mount_table(bind_props({ data, columns, show_controls: true, search: true }, state))
      await open_controls()
      // each column's selects are named after it (they were unlabeled)
      const color_labels = () =>
        [...document.querySelectorAll(`.col-color-row select`)].map((sel) =>
          sel.getAttribute(`aria-label`),
        )
      const score_labels = [`Score color scheme`, `Score better direction`]
      expect(color_labels()).toStrictEqual(score_labels)
      expect(fill(0, 1)).not.toBe(``) // it paints
      // a resize writes column_prefs: the control list must not rescan the text column
      model_reads = 0
      state.column_prefs = { Model: { width: 120 } }
      await tick()
      expect(model_reads).toBe(0)
      expect(color_labels()).toStrictEqual(score_labels)

      cell_reads = 0
      await settle_search(state, `a`) // first search indexes all cells, keeping every row
      expect(cell_reads).toBe(data.length * columns.length)
      cell_reads = 0
      await settle_search(state, `beta`) // filters away every numeric Score
      expect(cell_reads).toBe(0)
      expect(col_values(`Model`)).toStrictEqual([`beta`])
      expect(color_labels()).toStrictEqual(score_labels)
    })

    // DataTable discovers the columns of a table given none; the color controls ignored those,
    // so a data-only table painted cells it offered no control for
    it(`offers color controls on discovered columns and stores picked schemes as prefs`, async () => {
      const state = $state({ column_prefs: {} satisfies Record<string, ColumnPrefs> })
      const data = [
        { Model: `a`, Score: 1 },
        { Model: `b`, Score: 2 },
      ]
      mount_table(bind_props({ data, show_controls: true }, state))
      await open_controls()
      const scheme = doc_query(`select[aria-label="Score color scheme"]`, HTMLSelectElement)
      const bg = () => fill(0, 1)
      const viridis_bg = bg()
      expect(viridis_bg).not.toBe(``)
      for (const [picked, prefs] of [
        [`interpolatePlasma`, { Score: { color_scale: `interpolatePlasma` } }],
        // picking the default back clears the pref instead of storing it
        [`interpolateViridis`, { Score: {} }],
      ] as const) {
        scheme.value = picked
        scheme.dispatchEvent(new Event(`change`, { bubbles: true }))
        await tick()
        expect(state.column_prefs).toStrictEqual(prefs)
        expect(bg() === viridis_bg).toBe(picked === `interpolateViridis`)
      }
    })

    // the select shows Viridis for these too, but picking it must not restore `off` or the function
    it.each([null, { scheme: () => `rgb(1, 2, 3)` }])(
      `picking Viridis on a column with color_scale %o colors it with Viridis`,
      async (color_scale) => {
        const state = $state({ column_prefs: {} satisfies Record<string, ColumnPrefs> })
        const columns: Column[] = [{ id: `Score`, label: `Score`, color_scale }]
        const data = [{ Score: 1 }, { Score: 2 }]
        mount_table(bind_props({ data, columns, show_controls: true }, state))
        await open_controls()
        const scheme = doc_query(`select[aria-label="Score color scheme"]`, HTMLSelectElement)
        for (const picked of [`interpolatePlasma`, `interpolateViridis`] as const) {
          scheme.value = picked
          scheme.dispatchEvent(new Event(`change`, { bubbles: true }))
          await tick()
          expect(state.column_prefs).toStrictEqual({ Score: { color_scale: picked } })
        }
        expect(fill(0, 0)).toBe(`#440154`)
      },
    )
  })
})
