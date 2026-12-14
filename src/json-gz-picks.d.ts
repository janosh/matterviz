// vite_plugin_json_gz picks these keys of every element (element/core.ts)
declare module '#lib/element/data.json.gz?keys=*' {
  import type { ElementCore } from '#lib/element/core.ts'

  const elements: ElementCore[]
  export default elements
}
