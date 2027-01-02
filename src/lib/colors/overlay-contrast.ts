import { pick_contrast_color } from 'svelte-widgets/attachments'
import { opaque_contrast_color, type Paint } from './index.ts'

// Black or white for a mark over `fills`, the opaque colors sampled behind it (null where there are
// none), plus a halo in the other color where no single one reads on all of them. Null for a mark
// mostly off the fills, which keeps its own color.
export function ink_over(
  fills: readonly (string | null)[],
): { ink: string; halo?: string } | null {
  const inks = fills.map((fill) => fill && opaque_contrast_color(fill))
  const count = (ink: string) => inks.filter((other) => other === ink).length
  const [n_black, n_white] = [count(`black`), count(`white`)]
  if (2 * (n_black + n_white) <= inks.length) return null
  const [ink, halo] = n_black >= n_white ? [`black`, `white`] : [`white`, `black`]
  return inks.every((other) => other === ink) ? { ink } : { ink, halo }
}

// Text and icons over a picture need no box behind them if each is black or white, whichever
// reads better on what it covers, plus a glow in the other color for mixed backgrounds.
//
// Components mark theirs with `data-overlay-parts`: a selector for the parts to color one by
// one, relative to the marked element, or an empty string for the element itself.
const parts_of = (host: HTMLElement): HTMLElement[] =>
  [...host.querySelectorAll<HTMLElement>(`[data-overlay-parts]`)].flatMap((node) => {
    const { overlayParts: selector } = node.dataset
    return selector ? [...node.querySelectorAll<HTMLElement>(selector)] : [node]
  })

// Colors the marked parts in `host` centered over `picture`, also those added later. Call
// again when the picture, its size or `paint_behind`'s result changes. Boxes are relative to
// the picture. Returns the cleanup, which puts the parts' own colors back.
export function contrast_overlays(
  host: HTMLElement,
  picture: HTMLElement,
  paint_behind: (box: DOMRect) => Paint,
): () => void {
  let colored: { style: CSSStyleDeclaration; color: string; textShadow: string }[] = []
  const clear = () => {
    for (const { style, color, textShadow } of colored) {
      style.color = color
      style.textShadow = textShadow
    }
  }
  const update = () => {
    clear()
    const { left, right, top, bottom } = picture.getBoundingClientRect()
    // all boxes are read before any style is written, so the page is laid out once
    const covering = parts_of(host).flatMap((node) => {
      const box = node.getBoundingClientRect()
      const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2]
      const is_over = x >= left && x <= right && y >= top && y <= bottom
      const behind = new DOMRect(box.left - left, box.top - top, box.width, box.height)
      return is_over
        ? [{ style: node.style, ink: pick_contrast_color(paint_behind(behind)) }]
        : []
    })
    colored = covering.map(({ style, ink }) => {
      const { color, textShadow } = style
      style.color = ink
      style.textShadow = `0 0 3px ${ink === `black` ? `white` : `black`}`
      return { style, color, textShadow }
    })
  }
  update()
  const observer = new MutationObserver(update)
  // what moves or resizes parts, except inline styles, which are written here
  observer.observe(host, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: [`class`],
  })
  return () => {
    observer.disconnect()
    clear()
  }
}
