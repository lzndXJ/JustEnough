package com.justenough.gallery

import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

class OcrInputTest {
    private fun frame(id: Int, offset: Int, size: Int, value: Byte = 1) =
        ByteBuffer.allocate(OcrInput.HEADER + size)
            .putInt(id).putInt(offset).put(ByteArray(size) { value }).array()

    @Test fun rejectsUnboundedInputBeforeAllocating() {
        assertTrue(OcrInput.validSize(1080, 10800))
        assertTrue(OcrInput.validSize(2976, 3968))
        for (args in listOf(
            listOf(0, 1, 1, 1), listOf(1, 0, 1, 1), listOf(1, 12001, 1, 1),
            listOf(1, 4000, 3001, 1), listOf(1, Int.MAX_VALUE, 2, 1),
            listOf(1, 1, 1, 0), listOf(1, 1, 1, OcrInput.LIMIT + 1)
        )) {
            assertThrows(IllegalArgumentException::class.java) { OcrInput(args[0], args[1], args[2], args[3]) }
        }
    }

    @Test fun interleavedFramesCannotCrossTasksOrOverwriteAcceptedBytes() {
        val size = OcrInput.CHUNK
        val first = OcrInput(1, 720, 1280, size + 1)
        val next = OcrInput(2, 720, 1280, size + 1)
        first.append(frame(1, 0, size))
        next.append(frame(2, 0, size, 2))
        for (invalid in listOf(frame(1, size, 1), frame(2, 0, size), frame(2, size, 0),
                frame(2, size, 2), frame(2, size - 1, 1), ByteArray(7))) {
            assertThrows(IllegalArgumentException::class.java) { next.append(invalid) }
        }
        assertEquals(size, next.offset)
        next.append(frame(2, size, 1, 2))
        assertThrows(IllegalArgumentException::class.java) { next.append(frame(2, size, 1)) }
        assertArrayEquals(ByteArray(size + 1) { 2 }, next.bytes)
        assertEquals(0, first.bytes.last().toInt())
    }

    @Test fun failedWarmupIsRetriedAndMemoryReleaseIsIdempotent() {
        var attempts = 0
        var released = 0
        val slot = ModelSlot {
            check(++attempts > 1)
            AutoCloseable { released++ }
        }
        assertThrows(IllegalStateException::class.java) { slot.get() }
        assertFalse(slot.ready)
        val warm = slot.get()
        repeat(5) { assertSame(warm, slot.get()) }
        assertEquals(2, attempts)
        slot.close()
        slot.close()
        assertFalse(slot.ready)
        assertEquals(1, released)
        assertNotSame(warm, slot.get())
        slot.close()
        assertEquals(2, released)
    }

    @Test fun lowRamAndThermalStatusLimitCpuParallelism() {
        assertEquals(1, NativeOcrBridge.threadCount(2, false, false))
        assertEquals(1, NativeOcrBridge.threadCount(8, true, true))
        assertEquals(2, NativeOcrBridge.threadCount(8, false, true))
        assertEquals(2, NativeOcrBridge.threadCount(4, false, false))
        assertEquals(3, NativeOcrBridge.threadCount(8, false, false))
    }
}
