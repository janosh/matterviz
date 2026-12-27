import { pick_contrast_color } from 'svelte-widgets/attachments'
import type { Paint } from './index.ts'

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
// again when the picture, its size or `paint_behind`'s result changes. Returns the cleanup.
export function contrast_overlays(
  host: HTMLElement,
  picture: HTMLElement,
  paint_behind: (box: DOMRect) => Paint,
): () => void {
  let colored: HTMLElement[] = []
  const clear = () => {
    for (const { style } of colored) {
      style.color = ``
      style.textShadow = ``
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
      return is_over ? [{ node, color: pick_contrast_color(paint_behind(box)) }] : []
    })
    for (const { node, color } of covering) {
      node.style.color = color
      node.style.textShadow = `0 0 3px ${color === `black` ? `white` : `black`}`
    }
    colored = covering.map(({ node }) => node)
  }
  update()
  const observer = new MutationObserver(update)
  observer.observe(host, { childList: true, subtree: true })
  return () => {
    observer.disconnect()
    clear()
  }
}
