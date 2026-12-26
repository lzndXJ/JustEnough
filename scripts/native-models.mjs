import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import assert from 'node:assert/strict'

// prepare:models 已核对固定版本 tar 的完整摘要。只索引两个已知成员，不按归档路径解包。
function members(tar, name) {
  const entries = new Map()
  for (let at = 0; at + 512 <= tar.length && tar[at];) {
    const header = tar.subarray(at, at + 512)
    const path = header.toString('ascii', 0, 100).split('\0')[0]
    const size = parseInt(header.toString('ascii', 124, 136), 8)
    const offset = at + 512
    assert.ok(Number.isSafeInteger(size) && size >= 0 && offset + size <= tar.length)
    if (header[156] === 48 || header[156] === 0) {
      assert.ok(!entries.has(path))
      entries.set(path, { offset, bytes: tar.subarray(offset, offset + size) })
    }
    at = offset + Math.ceil(size / 512) * 512
  }
  const entry = suffix => {
    const item = entries.get(name + '_onnx_infer/inference.' + suffix)
    assert.ok(item?.bytes.length, '模型缺少 ' + suffix)
    return item
  }
  return { model: entry('onnx'), config: load(entry('yml').bytes.toString('utf8')) }
}

export async function indexNativeModels(root) {
  const index = []
  const sha = bytes => createHash('sha256').update(bytes).digest('hex')
  for (const kind of ['det', 'rec']) {
    const name = 'PP-OCRv6_small_' + kind
    const tar = await readFile(new URL('web/ocr-runtime/' + name + '.tar', root))
    const { model, config } = members(tar, name)
    assert.equal(config.Global.model_name, name)
    const post = config.PostProcess
    const ops = config.PreProcess.transform_ops
    assert.equal(ops[0].DecodeImage.img_mode, 'BGR')
    if (kind === 'det') {
      assert.deepEqual([post.name, post.thresh, post.box_thresh, post.unclip_ratio, post.max_candidates],
        ['DBPostProcess', 0.2, 0.45, 1.4, 3000])
      const norm = ops.find(op => op.NormalizeImage).NormalizeImage
      assert.deepEqual([norm.mean, norm.std, norm.scale], [[0.485, 0.456, 0.406], [0.229, 0.224, 0.225], '1./255.'])
    } else {
      assert.equal(post.name, 'CTCLabelDecode')
      assert.deepEqual(ops.find(op => op.RecResizeImg).RecResizeImg.image_shape, [3, 48, 320])
      const chars = post.character_dict
      assert.equal(chars.length, 18708)
      assert.ok(chars.every(c => typeof c === 'string' && !/[\r\n]/.test(c) && c.length))
      // 0 为 CTC 空白，最后一类是 SDK 追加的空格。按行保存，包含非 BMP 字符。
      const dict = [...chars, ' '].join('\n') + '\n'
      await writeFile(new URL('ocr-dict.txt', root), dict)
      index.push('dict.sha256=' + sha(dict))
    }
    index.push(kind + '.offset=' + model.offset, kind + '.size=' + model.bytes.length,
      kind + '.sha256=' + sha(model.bytes))
  }
  await writeFile(new URL('ocr-index.properties', root), index.join('\n') + '\n')
}
