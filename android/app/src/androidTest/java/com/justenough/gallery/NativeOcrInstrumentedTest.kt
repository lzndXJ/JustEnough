package com.justenough.gallery

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.justenough.gallery.ocr.Paddle
import com.justenough.gallery.ocr.PaddleModels
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.CancellationException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.opencv.android.OpenCVLoader

@RunWith(AndroidJUnit4::class)
class NativeOcrInstrumentedTest {
    private val width = 720
    private val height = 1280

    // 仅在内存中画虚构订单。逆时针写入的 JPEG 带 EXIF 6，解码后应恢复竖屏坐标。
    private fun order(phone: String, rotated: Boolean): ByteArray {
        val bitmap = Bitmap.createBitmap(
            if (rotated) height else width,
            if (rotated) width else height,
            Bitmap.Config.ARGB_8888
        )
        val output = ByteArrayOutputStream()
        try {
            val canvas = Canvas(bitmap)
            canvas.drawColor(Color.WHITE)
            if (rotated) {
                canvas.translate(0f, width.toFloat())
                canvas.rotate(-90f)
            }
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.BLACK
                textSize = 52f
            }
            canvas.drawText("订单详情", 60f, 140f, paint)
            canvas.drawText("联系电话 $phone", 60f, 320f, paint)
            canvas.drawText("商品单价 649.00元", 60f, 560f, paint)
            canvas.drawText("实付金额 649.00元", 60f, 940f, paint)
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, 98, output))
        } finally {
            bitmap.recycle()
        }
        val jpeg = output.toByteArray()
        if (!rotated) return jpeg
        // APP1 / Exif，单个小端 IFD 条目 Orientation = 6。
        val orientation = byteArrayOf(
            -1, -31, 0, 34, 69, 120, 105, 102, 0, 0,
            73, 73, 42, 0, 8, 0, 0, 0, 1, 0,
            18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0
        )
        return jpeg.copyOfRange(0, 2) + orientation + jpeg.copyOfRange(2, jpeg.size)
    }

    private fun checkOrder(models: PaddleModels, phone: String, rotated: Boolean) {
        val bytes = order(phone, rotated)
        val stages = mutableListOf<String>()
        val words = AndroidImage.decode(bytes, width, height).use { image ->
            Paddle(models).use { task ->
                task.recognize(image) { stage, part, total ->
                    assertTrue(part == 1 && total == 1)
                    stages.add(stage)
                }
            }
        }
        assertTrue(stages == listOf("detect", "recognize"))
        assertTrue(words.all {
            it.confidence in 0.0..100.0 &&
                it.x0 >= 0 && it.x0 < it.x1 && it.x1 <= width &&
                it.y0 >= 0 && it.y0 < it.y1 && it.y1 <= height
        })

        // 断言只给出失败的字段类别，不让测试报告写入识别正文。
        fun checkRow(y: Int, x: Int, expected: String, label: String) {
            val row = words.filter { it.y0 <= y && it.y1 >= y }.sortedBy { it.x0 }
            assertTrue("$label 定位错误", row.any { it.x0 <= x && it.x1 >= x })
            val text = row.joinToString("") { it.text }.filterNot { it.isWhitespace() }
            assertTrue("$label 识别错误", text.contains(expected))
        }
        checkRow(120, 155, "订单", "标题")
        checkRow(300, 400, phone, "手机号")
        checkRow(540, 370, "649.00", "单价")
        checkRow(920, 370, "649.00", "实付金额")
    }

    @Test
    fun bundledModelsRecognizeTwoImagesAndCorrectExifAfterCancellation() {
        assertTrue(OpenCVLoader.initLocal())
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        PaddleModels(AndroidModels(context.assets), 2).use { models ->
            checkOrder(models, "13900003742", rotated = false)
            AndroidImage.decode(order("13800002681", false), width, height).use { image ->
                for (cancelOnDetect in listOf(false, true)) {
                    Paddle(models).use { task ->
                        if (!cancelOnDetect) task.cancel()
                        assertThrows(CancellationException::class.java) {
                            task.recognize(image) { stage, _, _ ->
                                assertTrue(cancelOnDetect && stage == "detect")
                                task.cancel()
                            }
                        }
                    }
                }
            }
            checkOrder(models, "13800002681", rotated = true)
        }
    }

    @Test
    fun encodedSizeCannotReplaceOrientedSize() {
        val bytes = order("13900003742", rotated = true)
        assertThrows(IllegalArgumentException::class.java) {
            AndroidImage.decode(bytes, height, width).use { }
        }
    }

    @Test
    fun bridgeCancelsStaleInputReusesSessionsAndRecoversFromMemoryPressure() {
        val test = InstrumentationRegistry.getInstrumentation()
        val bridge = NativeOcrBridge(test.targetContext, true)
        val messages = LinkedBlockingQueue<JSONObject>()
        val bytes = order("13900003742", false)
        fun send(id: Int, type: String) = test.runOnMainSync {
            val command = JSONObject().put("type", type).put("id", id).put("width", width)
                .put("height", height).put("size", bytes.size)
            bridge.text(command.toString()) { messages.add(JSONObject(it)) }
        }
        fun receive(id: Int): JSONObject {
            val msg = checkNotNull(messages.poll(45, TimeUnit.SECONDS))
            assertTrue(msg.getInt("id") == id)
            return msg
        }
        fun checkResult(id: Int, reused: Boolean) {
            send(id, "start")
            var offset = 0
            while (offset < bytes.size) {
                val ack = receive(id)
                assertTrue(ack.getString("type") == "ack" && ack.getInt("offset") == offset)
                val n = minOf(bytes.size - offset, OcrInput.CHUNK)
                val frame = ByteBuffer.allocate(n + 8).putInt(id).putInt(offset).put(bytes, offset, n).array()
                test.runOnMainSync {
                    bridge.bytes(frame.clone().also { ByteBuffer.wrap(it).putInt(id - 1) })
                    bridge.bytes(frame)
                }
                offset += n
            }
            var msg = receive(id)
            while (msg.getString("type") == "progress") msg = receive(id)
            assertTrue(msg.getString("type") == "result" && msg.getJSONArray("words").length() > 0)
            assertTrue(msg.getJSONObject("metrics").getBoolean("reused") == reused)
        }
        try {
            repeat(3) { send(0, "warmup") }
            send(1, "start")
            assertTrue(receive(1).getString("type") == "ack")
            send(1, "cancel")
            checkResult(2, true)
            test.runOnMainSync {
                bridge.suspendWork(background = true, picking = true)
                bridge.resume()
            }
            checkResult(3, true)
            test.runOnMainSync { bridge.suspendWork(background = false) }
            checkResult(4, false)
            test.runOnMainSync { bridge.suspendWork(background = true) }
            send(5, "start")
            assertTrue(receive(5).getString("code") == "CANCELLED")
        } finally {
            test.runOnMainSync { bridge.close() }
        }
    }
}
