package com.justenough.gallery

import android.net.Uri
import android.util.Base64
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.nio.ByteBuffer

internal interface MessageSender {
    val binary: Boolean
    fun sendText(text: String)
    fun sendBytes(bytes: ByteArray)
}

/** 所有状态变更与 WebView 消息回调均在主线程串行执行。 */
internal class GalleryBridge(private val activity: MainActivity) {
    private val scope = activity.lifecycleScope
    private var reply: MessageSender? = null
    private var pending: Uri? = null
    private var incomingId = 0
    private var requests: Channel<Int>? = null
    private var readJob: Job? = null
    private var lastOutputId = 0
    private var output: PngTransfer? = null
    private var expiry: Job? = null
    private var delivery: Job? = null
    val busy get() = output != null || requests != null || pending != null

    private fun post(type: String, id: Int = 0, key: String? = null, value: Int = 0) {
        val data = JSONObject().put("type", type).put("id", id)
        if (key != null) data.put(key, value)
        reply?.sendText(data.toString())
    }

    fun back(): Boolean {
        if (reply == null) return false
        post("back")
        return true
    }

    fun offer(uri: Uri): Boolean {
        if (output != null) return false
        if (reply == null) pending = uri else startReading(uri)
        return true
    }

    private fun stopReading() {
        requests?.close()
        requests = null
        readJob?.cancel()
        readJob = null
    }

    private fun startReading(uri: Uri) {
        stopReading()
        val id = --incomingId
        val pulls = Channel<Int>(1)
        requests = pulls
        post("import", id)
        readJob = scope.launch {
            try {
                val size = withContext(Dispatchers.IO) {
                    var offset = 0
                    var expected = withTimeout(30_000) { pulls.receive() }
                    val source = runInterruptible { checkNotNull(activity.contentResolver.openInputStream(uri)) }
                    source.use { stream ->
                        val frame = ByteArray(PngTransfer.CHUNK + PngTransfer.HEADER)
                        while (true) {
                            check(expected == offset)
                            val count = runInterruptible { stream.read(frame, PngTransfer.HEADER, PngTransfer.CHUNK) }
                            if (count < 0) break
                            check(count > 0 && offset + count <= 15 * 1024 * 1024)
                            ByteBuffer.wrap(frame).putInt(id).putInt(offset)
                            val part = frame.copyOf(PngTransfer.HEADER + count)
                            withContext(Dispatchers.Main) {
                                check(requests === pulls)
                                reply?.sendBytes(part)
                            }
                            offset += count
                            expected = withTimeout(30_000) { pulls.receive() }
                        }
                    }
                    offset
                }
                check(size > 0)
                post("end", id, "size", size)
            } catch (_: Exception) {
                if (requests === pulls) post("error", id)
            } finally {
                if (requests === pulls) requests = null
                pulls.close()
            }
        }
    }

    private fun resetOutput() {
        expiry?.cancel()
        expiry = null
        delivery?.cancel()
        delivery = null
        output = null
    }

    private fun ack(id: Int, offset: Int) {
        expiry?.cancel()
        expiry = scope.launch {
            delay(30_000)
            if (output?.id == id) {
                output = null
                post("error", id)
            }
        }
        val current = reply
        val data = JSONObject().put("type", "ack").put("id", id).put("offset", offset)
        if (current != null && !current.binary) data.put("binary", false)
        current?.sendText(data.toString())
    }

    private fun commit(png: PngTransfer) {
        check(delivery == null)
        expiry?.cancel()
        png.seal()
        delivery = scope.launch(start = CoroutineStart.LAZY) {
            try {
                when (png.action) {
                    "save" -> withContext(Dispatchers.IO) { saveCopy(activity.contentResolver, png) }
                    "share" -> SharedCopies.launch(activity, png)
                    else -> error("Invalid action")
                }
                ensureActive()
                post("done", png.id)
            } catch (_: Exception) {
                if (output === png) post("error", png.id)
            } finally {
                if (output === png) {
                    output = null
                    delivery = null
                }
            }
        }
        delivery?.start()
    }

    fun handleBytes(bytes: ByteArray, sender: MessageSender) {
        var id = 0
        try {
            require(bytes.size >= Int.SIZE_BYTES)
            val frameId = ByteBuffer.wrap(bytes).int
            val png = output ?: return
            if (frameId != png.id || delivery?.isActive == true) return
            id = frameId
            ack(id, png.append(bytes))
        } catch (_: Exception) {
            if (id != 0 && id == output?.id) resetOutput()
            else if (id == 0 && output != null) {
                val failedId = output?.id ?: 0
                resetOutput()
                post("error", failedId)
                return
            }
            post("error", id)
        }
    }

    fun handleText(raw: String, sender: MessageSender) {
        if (raw.startsWith("B:")) {
            val bytes = try {
                Base64.decode(raw.substring(2), Base64.DEFAULT)
            } catch (_: IllegalArgumentException) {
                val activeId = output?.id ?: 0
                if (activeId != 0) resetOutput()
                post("error", activeId)
                return
            }
            handleBytes(bytes, sender)
            return
        }
        var id = 0
        try {
            val data = JSONObject(raw)
            id = data.getInt("id")
            when (data.getString("type")) {
                "ready" -> {
                    if (reply != null) return
                    reply = sender
                    pending?.let { startReading(it) }
                    pending = null
                }
                "next" -> if (id == incomingId) {
                    check(requests?.trySend(data.getInt("offset"))?.isSuccess == true)
                }
                "begin" -> {
                    check(!busy && id > lastOutputId && reply != null)
                    lastOutputId = id
                    output = PngTransfer(id, data.getString("action"), data.getInt("size"), data.getString("sha256"))
                    ack(id, 0)
                }
                "commit" -> output?.takeIf { it.id == id }?.let { commit(it) }
                "cancel" -> {
                    if (id == incomingId) stopReading()
                    if (id == output?.id) resetOutput()
                }
                "exit" -> if (!busy) activity.finish()
            }
        } catch (_: Exception) {
            if (id == output?.id) resetOutput()
            if (id == incomingId) stopReading()
            post("error", id)
        }
    }

    fun close() {
        reply = null
        pending = null
        stopReading()
        resetOutput()
    }
}
