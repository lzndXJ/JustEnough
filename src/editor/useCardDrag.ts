import { onBeforeUnmount, ref, watch } from 'vue'
import type { Edits, Field } from '../contracts/index.ts'
import { reorderCardField } from './card.ts'

// 两侧都按字段 ID 排序。预览只提供已展示行，隐藏字段不参与命中。
export function useCardDrag(
  props: { fields: readonly Field[]; edits: Edits },
  commit: (next: Edits) => void,
  onStart?: () => void,
) {
  const dragging = ref<string>()
  const target = ref<string>()
  let gesture: { id: number; row: HTMLElement; root: HTMLElement; x: number; y: number } | undefined
  let timer: number | undefined
  let suppressClick = false

  function reset() {
    window.clearTimeout(timer)
    gesture = undefined
    dragging.value = target.value = undefined
  }
  watch(() => props.edits, reset)
  onBeforeUnmount(reset)

  function begin() {
    if (!gesture) return
    dragging.value = gesture.row.dataset.sortId
    suppressClick = true
    onStart?.()
  }

  function pointerdown(event: PointerEvent) {
    if (!event.isPrimary) return reset()
    suppressClick = false
    const element = event.target as Element
    const row = element.closest<HTMLElement>('[data-sort-id]')
    const root = event.currentTarget as HTMLElement
    if (event.button !== 0 || !row || element.closest('label, .card-controls')
      || root.querySelectorAll('[data-sort-id]').length < 2) return
    row.setPointerCapture(event.pointerId)
    gesture = { id: event.pointerId, row, root, x: event.clientX, y: event.clientY }
    if (event.pointerType === 'touch') timer = window.setTimeout(begin, 300)
  }

  function pointermove(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.id) return
    const { x, y, root } = gesture
    if (!dragging.value) {
      if (Math.hypot(event.clientX - x, event.clientY - y) < 6) return
      if (event.pointerType === 'touch') return reset()
      begin()
    }
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-sort-id]')
    target.value = over && root.contains(over) ? over.dataset.sortId : undefined
  }

  function pointerup(event: PointerEvent) {
    if (gesture?.id !== event.pointerId) return
    pointermove(event)
    const from = dragging.value
    const to = target.value
    reset()
    if (from && to && from !== to) commit(reorderCardField(props.fields, props.edits, from, to))
  }

  function cancel(event: PointerEvent) {
    if (event.pointerId === gesture?.id) reset()
  }

  const events = {
    pointerdown, pointermove, pointerup, pointercancel: cancel, lostpointercapture: cancel,
    touchmove(event: TouchEvent) {
      if (dragging.value && event.cancelable) event.preventDefault()
    },
    contextmenu(event: MouseEvent) {
      if (dragging.value) event.preventDefault()
    },
  }

  function dragClass(id?: string) {
    if (!id || !dragging.value || !gesture) return
    if (id === dragging.value) return 'sorting'
    if (id !== target.value) return
    const order = [...gesture.root.querySelectorAll('[data-sort-id]')].map(el => el.getAttribute('data-sort-id'))
    return order.indexOf(id) < order.indexOf(dragging.value) ? 'insert-before' : 'insert-after'
  }

  function filterClick(event: MouseEvent) {
    if (suppressClick && event.detail) {
      event.stopPropagation()
      event.preventDefault()
      suppressClick = false
    }
  }
  return { events, dragClass, filterClick }
}
