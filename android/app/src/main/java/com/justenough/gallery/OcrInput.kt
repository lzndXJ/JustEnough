package com.justenough.gallery

import java.nio.ByteBuffer

/** 单次请求的编码图片，与 PNG 交付使用不同的消息端口和任务编号。 */
internal class OcrInput(val id: Int, val width: Int, val height: Int, size: Int) {
    companion object {
        const val LIMIT = 15 * 1024 * 1024
        const val CHUNK = 256 * 1024
        const val HEADER = 8

        fun validSize(w: Int, h: Int) = w in 1..12000 && h in 1..12000 && w * h <= 12_000_000
    }

    init {
        require(id > 0 && validSize(width, height) && size in 1..LIMIT)
    }

    val bytes = ByteArray(size)
    var offset = 0
        private set

    fun append(frame: ByteArray) {
        val count = frame.size - HEADER
        require(count > 0 && count == minOf(CHUNK, bytes.size - offset))
        val buffer = ByteBuffer.wrap(frame)
        require(buffer.int == id && buffer.int == offset)
        buffer.get(bytes, offset, count)
        offset += count
    }
}

/** 只有串行推理队列持有实例。预热和正式请求按队列顺序复用，初始化失败不缓存。 */
internal class ModelSlot<T : AutoCloseable>(private val factory: () -> T) : AutoCloseable {
    private var model: T? = null
    val ready get() = model != null
    fun get() = model ?: factory().also { model = it }

    override fun close() {
        val current = model
        model = null
        current?.close()
    }
}
