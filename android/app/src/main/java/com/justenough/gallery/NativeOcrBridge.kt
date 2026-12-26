package com.justenough.gallery

import android.app.ActivityManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import com.justenough.gallery.ocr.Paddle
import com.justenough.gallery.ocr.PaddleModels
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.android.OpenCVLoader
import org.opencv.core.Core
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors

/** 独立的主框架同源端口。主线程仅协调任务；输入组装、解码、推理及 JSON 编码都在后台。 */
internal class NativeOcrBridge(context: Context, private val binary: Boolean) : AutoCloseable {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val models = ModelSlot {
        check(OpenCVLoader.initLocal())
        Core.setNumThreads(1)
        val memory = app.getSystemService(ActivityManager::class.java)
        val power = app.getSystemService(PowerManager::class.java)
        val threads = threadCount(Runtime.getRuntime().availableProcessors(), memory.isLowRamDevice,
            power.currentThermalStatus >= PowerManager.THERMAL_STATUS_MODERATE)
        PaddleModels(AndroidModels(app.assets), threads)
    }

    private class Task(val id: Int, val reply: (String) -> Unit) {
        @Volatile var stopped = false
        @Volatile var engine: Paddle? = null
        // 以下只在后台队列访问。
        var input: OcrInput? = null
        var readNs = 0L
        fun stop() {
            stopped = true
            engine?.cancel()
        }
    }

    private var current: Task? = null
    private var latestId = 0
    private var foreground = true
    private var closed = false
    private var warming = false
    private val expire = Runnable { cancel(notify = true) }
    private val idle = Runnable { if (current == null) release() }

    private fun release() {
        main.removeCallbacks(idle)
        if (!closed) worker.execute { runCatching { models.close() } }
    }

    private fun scheduleRelease(delay: Long = 60_000) {
        main.removeCallbacks(idle)
        if (!closed) main.postDelayed(idle, delay)
    }

    private fun warmup() {
        if (warming || current != null || !foreground) return
        main.removeCallbacks(idle)
        warming = true
        worker.execute {
            runCatching {
                val reused = models.ready
                val model = models.get()
                if (BuildConfig.DEBUG && !reused) {
                    Log.d("JustEnoughOCR", "warmup loadMs=${model.loadMs} initMs=${model.initMs} threads=${model.threads}")
                }
            }
            main.post {
                warming = false
                if (foreground && current == null) scheduleRelease()
            }
        }
    }

    private fun cancel(notify: Boolean) {
        val task = current ?: return
        current = null
        main.removeCallbacks(expire)
        task.stop()
        if (notify) task.reply(error(task.id, "CANCELLED"))
        scheduleRelease()
    }

    fun suspendWork(background: Boolean, picking: Boolean = false) {
        if (background) foreground = false
        cancel(notify = true)
        // 单独打开系统相册也可能触发 onStop。短暂保留空闲会话，不保留当前推理任务。
        if (picking) scheduleRelease(30_000) else release()
    }

    fun resume() {
        if (!foreground && current == null) scheduleRelease()
        foreground = true
    }

    fun newPage() {
        cancel(notify = false)
        latestId = 0
    }

    override fun close() {
        if (closed) return
        cancel(notify = false)
        release()
        closed = true
        worker.shutdown()
    }

    private fun message(type: String, id: Int) = JSONObject().put("type", type).put("id", id)
        .also { if (BuildConfig.DEBUG) it.put("debug", true) }

    private fun error(id: Int, code: String) = message("error", id).put("code", code).toString()

    fun text(raw: String, reply: (String) -> Unit) {
        if (closed) return
        if (raw.startsWith("B:")) {
            if (!binary && raw.length <= (OcrInput.CHUNK + 8) * 4 / 3 + 8) {
                current?.let { task -> enqueue(task) { accept(task, Base64.decode(raw.substring(2), Base64.NO_WRAP)) } }
            }
            return
        }
        if (raw.length > 1024) return
        val data = runCatching { JSONObject(raw) }.getOrNull() ?: return
        val id = data.optInt("id", -1)
        when (data.optString("type")) {
            "warmup" -> if (id == 0) warmup()
            "release" -> if (id == 0 && current == null) release()
            "cancel" -> if (current?.id == id) cancel(notify = false)
            "start" -> {
                if (id <= latestId) return
                latestId = id
                cancel(notify = true)
                if (!foreground) {
                    reply(error(id, "CANCELLED"))
                    return
                }
                main.removeCallbacks(idle)
                val task = Task(id, reply)
                current = task
                main.postDelayed(expire, 45_000)
                enqueue(task) {
                    task.input = OcrInput(id, data.getInt("width"), data.getInt("height"), data.getInt("size"))
                    ack(task, 0)
                }
            }
        }
    }

    fun bytes(frame: ByteArray) {
        if (closed || !binary) return
        current?.let { task -> enqueue(task) { accept(task, frame) } }
    }

    private fun accept(task: Task, frame: ByteArray) {
        if (frame.size >= 4 && java.nio.ByteBuffer.wrap(frame).int != task.id) return
        val input = checkNotNull(task.input)
        val start = System.nanoTime()
        input.append(frame)
        task.readNs += System.nanoTime() - start
        if (input.offset < input.bytes.size) {
            ack(task, input.offset)
        } else {
            task.input = null
            recognize(task, input)
        }
    }

    private fun enqueue(task: Task, action: () -> Unit) {
        worker.execute {
            if (task.stopped) return@execute
            try {
                action()
            } catch (e: Throwable) {
                if (e is VirtualMachineError && e !is OutOfMemoryError) throw e
                if (task.stopped && (e is CancellationException || e is ai.onnxruntime.OrtException)) return@execute
                runCatching { models.close() }
                val code = when (e) {
                    is CancellationException -> "CANCELLED"
                    is IllegalArgumentException -> "INVALID_SIZE"
                    else -> "UNAVAILABLE"
                }
                dispatch(task, error(task.id, code), true)
            }
        }
    }

    private fun ack(task: Task, offset: Int) {
        dispatch(task, message("ack", task.id).put("offset", offset).put("binary", binary).toString())
    }

    private fun dispatch(task: Task, text: String, terminal: Boolean = false) {
        main.post {
            if (current !== task || task.stopped || closed) return@post
            if (terminal) {
                current = null
                main.removeCallbacks(expire)
                scheduleRelease()
            }
            task.reply(text)
        }
    }

    private fun recognize(task: Task, input: OcrInput) {
        val start = System.nanoTime()
        fun progress(stage: String, part: Int, total: Int) {
            if (task.stopped) throw CancellationException()
            dispatch(task, message("progress", task.id).put("stage", stage)
                .put("part", part).put("total", total).toString())
        }
        progress("prepare", 1, 1)
        val reused = models.ready
        val model = models.get()
        if (task.stopped) return
        val beforeDecode = System.nanoTime()
        AndroidImage.decode(input.bytes, input.width, input.height).use { image ->
            val decoded = System.nanoTime()
            Paddle(model).use { engine ->
                task.engine = engine
                try {
                    if (task.stopped) return
                    val words = engine.recognize(image, ::progress)
                    if (task.stopped) return
                    val rows = JSONArray()
                    for (word in words) {
                        rows.put(JSONObject().put("text", word.text).put("confidence", word.confidence)
                            .put("uncertain", word.uncertain).put("bbox", JSONObject()
                                .put("x0", word.x0).put("x1", word.x1).put("y0", word.y0).put("y1", word.y1)))
                    }
                    val result = message("result", task.id).put("words", rows)
                        .put("width", input.width).put("height", input.height)
                    if (BuildConfig.DEBUG) {
                        result.put("metrics", JSONObject()
                            .put("reused", reused).put("threads", model.threads)
                            .put("tiles", engine.tiles).put("boxes", engine.boxes)
                            .put("loadMs", if (reused) 0L else model.loadMs)
                            .put("initMs", if (reused) 0L else model.initMs)
                            .put("readMs", task.readNs / 1e6).put("decodeMs", (decoded - beforeDecode) / 1e6)
                            .put("preprocessMs", engine.preprocessNs / 1e6).put("detMs", engine.detNs / 1e6)
                            .put("recMs", engine.recNs / 1e6).put("retryMs", engine.retryNs / 1e6)
                            .put("mergeMs", engine.mergeNs / 1e6).put("nativeMs", (System.nanoTime() - start) / 1e6))
                    }
                    val text = result.toString()
                    check(text.length <= 4 * 1024 * 1024)
                    dispatch(task, text, true)
                } finally {
                    task.engine = null
                }
            }
        }
    }

    companion object {
        fun threadCount(cores: Int, lowMemory: Boolean, warm: Boolean) = when {
            cores <= 2 || lowMemory -> 1
            warm || cores < 6 -> 2
            else -> 3
        }
    }
}
