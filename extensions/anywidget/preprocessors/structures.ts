import { structure_from_json, structures_from_binary } from 'matterviz'
import { is_binary_envelope } from 'matterviz/io'
import { is_plain_object } from 'svelte-widgets/utils'

// Every structure in `value` (lone, listed, labeled or the images of a NEB path) as the JSON
// file parser reads it, which fills in what hand-written dicts leave out and names bad sites.
// Coordinates stay unwrapped, as Python gave them.
export const read_structures = (value: unknown): unknown => {
  if (is_binary_envelope(value)) return structures_from_binary(value)
  if (Array.isArray(value)) return value.map(read_structures)
  if (!is_plain_object(value)) return value
  if (Array.isArray(value.sites))
    return structure_from_json(value as Parameters<typeof structure_from_json>[0], {
      wrap: false,
    })
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, read_structures(item)]),
  )
}
