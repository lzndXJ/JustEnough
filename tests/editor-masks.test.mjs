import test from 'node:test'
import assert from 'node:assert/strict'
import { createSession } from '../src/app/index.ts'
import {
  addMask,
  clampRect,
  clientToImagePoint,
  createRectFromDrag,
  moveMask,
  nextMaskId,
  rectToPercentStyle,
  rectToStageBox,
  rectsEqual,
  removeMask,
  resizeMask,
  updateMask,
} from '../src/editor/masks.ts'
import { services, source } from './fixtures.ts'

const image = { width: 1000, height: 800 }

test('拖动新增遮挡框支持任意方向，零面积点击忽略，ID 递增不冲突', () => {
  assert.equal(createRectFromDrag({ x: 100, y: 100 }, { x: 100, y: 200 }, image), undefined)
  assert.equal(createRectFromDrag({ x: 100, y: 100 }, { x: 200, y: 100 }, image), undefined)

  const reversed = createRectFromDrag({ x: 320, y: 260 }, { x: 120, y: 140 }, image)
  assert.deepEqual(reversed, { x: 120, y: 140, width: 200, height: 120 })

  const firstList = addMask([], reversed, image)
  assert.equal(firstList.length, 1)
  assert.equal(firstList[0].id, 'manual-1')

  const secondList = addMask(firstList, { x: 950, y: 760, width: 120, height: 80 }, image)
  assert.equal(firstList.length, 1, '新增不应就地修改原数组')
  assert.equal(secondList.length, 2)
  assert.equal(secondList[1].id, 'manual-2')
  assert.deepEqual(secondList[1], { id: 'manual-2', x: 880, y: 720, width: 120, height: 80 })
  assert.equal(nextMaskId([{ id: 'manual-7', x: 0, y: 0, width: 10, height: 10 }]), 'manual-8')
})

test('移动遮挡框保持宽高严格不变，并限制在原图边界内', () => {
  const origin = { id: 'manual-1', x: 100, y: 120, width: 200, height: 80 }
  const moved = moveMask(origin, 45, -30, image)
  assert.deepEqual(moved, { id: 'manual-1', x: 145, y: 90, width: 200, height: 80 })
  assert.deepEqual(origin, { id: 'manual-1', x: 100, y: 120, width: 200, height: 80 })

  const clampedTopLeft = moveMask(origin, -500, -500, image)
  assert.deepEqual(clampedTopLeft, { id: 'manual-1', x: 0, y: 0, width: 200, height: 80 })

  const clampedBottomRight = moveMask(origin, 2000, 2000, image)
  assert.deepEqual(clampedBottomRight, { id: 'manual-1', x: 800, y: 720, width: 200, height: 80 })
})

test('八方向位移缩放：单击零位移完全不变，拖动时固定对边并约束最小尺寸与边界', () => {
  const base = { id: 'manual-1', x: 200, y: 200, width: 300, height: 160 }

  // 零位移（如单击手柄中心未拖动就松开）不得改变任何边界
  for (const handle of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    assert.deepEqual(resizeMask(base, handle, 0, 0, image), base)
  }

  assert.deepEqual(resizeMask(base, 'e', 150, 40, image), {
    id: 'manual-1', x: 200, y: 200, width: 450, height: 160,
  })
  assert.deepEqual(resizeMask(base, 'w', -100, 40, image), {
    id: 'manual-1', x: 100, y: 200, width: 400, height: 160,
  })
  assert.deepEqual(resizeMask(base, 'n', 40, -80, image), {
    id: 'manual-1', x: 200, y: 120, width: 300, height: 240,
  })
  assert.deepEqual(resizeMask(base, 's', 40, 140, image), {
    id: 'manual-1', x: 200, y: 200, width: 300, height: 300,
  })
  assert.deepEqual(resizeMask(base, 'nw', -50, -50, image), {
    id: 'manual-1', x: 150, y: 150, width: 350, height: 210,
  })
  assert.deepEqual(resizeMask(base, 'ne', 100, -60, image), {
    id: 'manual-1', x: 200, y: 140, width: 400, height: 220,
  })
  assert.deepEqual(resizeMask(base, 'sw', -80, 60, image), {
    id: 'manual-1', x: 120, y: 200, width: 380, height: 220,
  })
  assert.deepEqual(resizeMask(base, 'se', 900, 700, image), {
    id: 'manual-1', x: 200, y: 200, width: 800, height: 600,
  })

  // 拖过对边时不得翻转为负宽负高，必须保留最小边长且对边固定在 (500, 360)
  const collapsed = resizeMask(base, 'nw', 700, 500, image, 12)
  assert.deepEqual(collapsed, { id: 'manual-1', x: 488, y: 348, width: 12, height: 12 })

  // 极小图片下仍生成合法矩形
  const tiny = resizeMask({ id: 'manual-1', x: 1, y: 1, width: 4, height: 4 }, 'se', -10, -10, { width: 6, height: 6 }, 12)
  assert.deepEqual(tiny, { id: 'manual-1', x: 1, y: 1, width: 4, height: 4 })
})

test('更新与删除遮挡框保持不可变性', () => {
  const initial = [
    { id: 'manual-1', x: 10, y: 20, width: 100, height: 50 },
    { id: 'manual-2', x: 300, y: 400, width: 120, height: 60 },
  ]
  const updated = updateMask(initial, { id: 'manual-1', x: 30, y: 40, width: 150, height: 70 }, image)
  assert.equal(initial[0].x, 10)
  assert.deepEqual(updated[0], { id: 'manual-1', x: 30, y: 40, width: 150, height: 70 })
  assert.deepEqual(updated[1], initial[1])

  const removed = removeMask(updated, 'manual-1')
  assert.equal(updated.length, 2)
  assert.deepEqual(removed, [initial[1]])
  assert.ok(rectsEqual(removed[0], initial[1]))
})

test('画布显示比例改变后，同一遮挡框对应的原图区域完全不变', () => {
  const mask = { id: 'manual-1', x: 250, y: 200, width: 300, height: 160 }
  const style = rectToPercentStyle(mask, image)
  assert.deepEqual(style, { left: '25%', top: '25%', width: '30%', height: '20%' })

  const stages = [
    { left: 40, top: 80, width: 500, height: 400 },
    { left: 16, top: 64, width: 320, height: 256 },
    { left: 120, top: 90, width: 750, height: 600 },
  ]

  for (const stage of stages) {
    const rendered = rectToStageBox(mask, stage, image)
    const topLeft = clientToImagePoint(stage.left + rendered.x, stage.top + rendered.y, stage, image)
    const bottomRight = clientToImagePoint(
      stage.left + rendered.x + rendered.width,
      stage.top + rendered.y + rendered.height,
      stage,
      image,
    )
    const restored = createRectFromDrag(topLeft, bottomRight, image)
    assert.deepEqual(restored, { x: mask.x, y: mask.y, width: mask.width, height: mask.height })
  }

  // 验证 README 示例：800px 宽原图缩到 400px 显示，距左 50px 对应原图 x = 100
  const point = clientToImagePoint(150, 80, { left: 100, top: 30, width: 400, height: 200 }, { width: 800, height: 400 })
  assert.deepEqual(point, { x: 100, y: 100 })
})

test('增删、移动、缩放遮挡框接入会话时均使旧预览失效且坐标满足原图边界', async () => {
  const session = createSession(source, 'public_post', services)
  const size = { width: source.width, height: source.height }

  // 1. 新增遮挡框
  const added = addMask(session.editorProps().edits.masks, { x: 40, y: 60, width: 120, height: 80 }, size)
  session.update({ ...session.editorProps().edits, masks: added })
  const previewAfterAdd = await session.preview()

  // 2. 移动遮挡框后旧预览必须失效
  const moved = updateMask(added, moveMask(added[0], 30, 20, size), size)
  session.update({ ...session.editorProps().edits, masks: moved })
  assert.throws(() => session.confirm(previewAfterAdd), /STALE_PREVIEW/)
  const previewAfterMove = await session.preview()

  // 3. 缩放遮挡框后旧预览必须失效
  const resized = updateMask(moved, resizeMask(moved[0], 'se', 50, 40, size), size)
  session.update({ ...session.editorProps().edits, masks: resized })
  assert.throws(() => session.confirm(previewAfterMove), /STALE_PREVIEW/)
  const previewAfterResize = await session.preview()

  // 4. 删除遮挡框后旧预览必须失效
  const removed = removeMask(resized, resized[0].id)
  session.update({ ...session.editorProps().edits, masks: removed })
  assert.throws(() => session.confirm(previewAfterResize), /STALE_PREVIEW/)

  // 边界裁剪保证异常输入也能回落到合法原图矩形
  const clamped = clampRect({ x: -20, y: -10, width: 9999, height: 9999 }, size)
  assert.deepEqual(clamped, { x: 0, y: 0, width: size.width, height: size.height })
})
