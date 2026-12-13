'use client'

import { useEffect, useRef, useState } from 'react'
import { GripVertical } from 'lucide-react'

// Drag-to-reorder for the line items of an entry form (Quotation/PI and
// Invoice). Built on Pointer Events, not native HTML5 drag, so it works with
// touch as well as a mouse -- the same approach as NavigationManager. Drag a
// row's grip; a line shows where it will land. Near the top/bottom edge of the
// scrolling dialog/page the view auto-scrolls; Esc cancels. The grip also takes
// ArrowUp/ArrowDown from the keyboard.
//
// Usage: `const { listRef, ...reorder } = useLineReorder(move)`; put
// `ref={listRef}` on the element wrapping the rows, `data-line-row`
// on each row (with `relative`), and render <LineDropMarkers> + <LineGrip> in it.
// In a table: `useLineReorder<HTMLTableSectionElement>` with the ref on <tbody>,
// `data-line-row` + `lineDropRowClass()` on each <tr>, the grip in a cell.
// `onMove(from, to)` gets final indexes, the same contract as react-hook-form's
// useFieldArray `move`.

// Nearest ancestor that scrolls vertically, for auto-scroll while dragging.
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n
  }
  return document.scrollingElement as HTMLElement | null
}

// T: the element wrapping the rows -- a <div> for the grid forms, a <tbody> for tables.
export function useLineReorder<T extends HTMLElement = HTMLDivElement>(onMove: (from: number, to: number) => void) {
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  // The gap the row would drop into: 0..rowCount (before row i, or after the last).
  const [dropGap, setDropGap] = useState<number | null>(null)
  const dropGapRef = useRef<number | null>(null)
  const listRef = useRef<T>(null)
  const onMoveRef = useRef(onMove)
  useEffect(() => { onMoveRef.current = onMove })

  const beginDrag = (idx: number) => (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    dropGapRef.current = idx
    setDragFrom(idx); setDropGap(idx)
  }

  useEffect(() => {
    if (dragFrom === null) return
    const scroller = scrollParentOf(listRef.current)
    const gapAt = (y: number) => {
      const rows = listRef.current ? Array.from(listRef.current.querySelectorAll<HTMLElement>('[data-line-row]')) : []
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect()
        if (y < r.top + r.height / 2) return i
      }
      return rows.length
    }
    const track = (y: number) => {
      const gap = gapAt(y)
      if (gap !== dropGapRef.current) { dropGapRef.current = gap; setDropGap(gap) }
    }
    let lastY: number | null = null
    let raf = 0
    const tick = () => {
      if (scroller && lastY !== null) {
        const isPage = scroller === document.scrollingElement
        const top = isPage ? 0 : scroller.getBoundingClientRect().top
        const bottom = isPage ? window.innerHeight : scroller.getBoundingClientRect().bottom
        const edge = 48
        const before = scroller.scrollTop
        if (lastY < top + edge) scroller.scrollTop -= 12
        else if (lastY > bottom - edge) scroller.scrollTop += 12
        if (scroller.scrollTop !== before) track(lastY)
      }
      raf = requestAnimationFrame(tick)
    }
    const onPointerMove = (e: PointerEvent) => { lastY = e.clientY; track(e.clientY) }
    const finish = (commit: boolean) => () => {
      const gap = dropGapRef.current
      if (commit && gap !== null) {
        const to = gap > dragFrom ? gap - 1 : gap
        if (to !== dragFrom) onMoveRef.current(dragFrom, to)
      }
      dropGapRef.current = null
      setDropGap(null)
      setDragFrom(null)
    }
    const onUp = finish(true)
    const onCancel = finish(false)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    raf = requestAnimationFrame(tick)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey)
    }
  }, [dragFrom])

  // Dropping a row right above or below itself changes nothing -- no marker there.
  const showDropLine = (gap: number) => dragFrom !== null && dropGap === gap && gap !== dragFrom && gap !== dragFrom + 1

  return { listRef, dragFrom, beginDrag, showDropLine, move: onMove }
}

// What the grip/markers need -- everything but the list ref, which goes on the wrapper.
export type LineReorder = Omit<ReturnType<typeof useLineReorder<HTMLElement>>, 'listRef'>

// The drop-position line(s) for row `index` (above it; below it too on the last row).
export function LineDropMarkers({ reorder, index, count }: { reorder: LineReorder; index: number; count: number }) {
  return (
    <>
      {reorder.showDropLine(index) && <div className="pointer-events-none absolute inset-x-0 -top-px h-0.5 bg-primary" />}
      {index === count - 1 && reorder.showDropLine(count) && <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 bg-primary" />}
    </>
  )
}

// Table rows can't hold the absolutely-positioned markers above, so a <tr>
// shows the drop position as a thick top (or, on the last row, bottom) border.
export function lineDropRowClass(reorder: LineReorder, index: number, count: number): string {
  if (reorder.showDropLine(index)) return '[&>td]:border-t-2 [&>td]:border-t-primary'
  if (index === count - 1 && reorder.showDropLine(count)) return '[&>td]:border-b-2 [&>td]:border-b-primary'
  return ''
}

// The ⋮⋮ handle. Hidden when there's only one line.
export function LineGrip({ reorder, index, count }: { reorder: LineReorder; index: number; count: number }) {
  if (count < 2) return null
  return (
    <button
      type="button"
      onPointerDown={reorder.beginDrag(index)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' && index > 0) { e.preventDefault(); reorder.move(index, index - 1) }
        if (e.key === 'ArrowDown' && index < count - 1) { e.preventDefault(); reorder.move(index, index + 1) }
      }}
      className="touch-none cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground py-1.5 -ml-1.5 shrink-0"
      title="Drag to move this line (or focus and use the arrow keys)"
      aria-label={`Move line ${index + 1}`}
    >
      <GripVertical className="size-4" />
    </button>
  )
}
