import assert from 'node:assert/strict'

// 原图解码前选区容器可能没有尺寸，弹窗入场动画也会改变拖动坐标。
export async function cropBounds(page) {
  const area = page.locator('.crop-source')
  await area.locator('img').evaluate(async image => {
    await image.decode()
    await Promise.all(image.closest('dialog').getAnimations().map(animation => animation.finished))
  })
  const box = await area.boundingBox()
  assert.ok(box && box.width > 0 && box.height > 0, '框选图片应已显示且尺寸有效')
  return box
}
