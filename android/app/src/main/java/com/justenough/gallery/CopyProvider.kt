package com.justenough.gallery

import android.content.ClipData
import android.content.ComponentName
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.MatrixCursor
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.ProxyFileDescriptorCallback
import android.os.SystemClock
import android.os.storage.StorageManager
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.OsConstants
import java.io.FileNotFoundException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// 仅在内存中暂存用户确认后的 PNG 副本。原图路径、截图及 OCR 正文均不落盘。
internal object SharedCopies {
    private const val LIFETIME_MS = 10 * 60_000L
    private data class Entry(val png: PngTransfer, val until: Long)
    private val entries = ConcurrentHashMap<Uri, Entry>()
    private val main = Handler(Looper.getMainLooper())

    fun find(uri: Uri): PngTransfer? =
        entries[uri]?.takeIf { SystemClock.elapsedRealtime() < it.until }?.png

    private fun expire(context: Context, uri: Uri) {
        entries.remove(uri)
        context.revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    fun launch(activity: MainActivity, png: PngTransfer) {
        val app = activity.applicationContext
        entries.keys.filter { find(it) == null }.forEach { expire(app, it) }
        // 在内存预算内保留近期未过期的分享副本；若超出数量或总字节上限，优先回收最早的一份。
        while (entries.isNotEmpty() &&
            (entries.size >= 8 || entries.values.sumOf { it.png.size } + png.size > PngTransfer.MAX_SIZE)) {
            val oldest = entries.entries.minByOrNull { it.value.until }?.key ?: break
            expire(app, oldest)
        }
        check(entries.size < 8 && entries.values.sumOf { it.png.size } + png.size <= PngTransfer.MAX_SIZE)
        val uri = Uri.parse("content://${app.packageName}.copies/${UUID.randomUUID()}/JustEnough.png")
        entries[uri] = Entry(png, SystemClock.elapsedRealtime() + LIFETIME_MS)
        try {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newUri(app.contentResolver, "JustEnough", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(send, "分享遮挡后的副本").apply {
                putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(activity, MainActivity::class.java)))
            }
            activity.startActivity(chooser)
            main.postDelayed({ expire(app, uri) }, LIFETIME_MS)
        } catch (error: Exception) {
            expire(app, uri)
            throw error
        }
    }
}

class CopyProvider : ContentProvider() {
    private val reader by lazy {
        Handler(HandlerThread("JustEnoughCopy").apply { start() }.looper)
    }

    override fun onCreate() = true
    override fun getType(uri: Uri): String? = SharedCopies.find(uri)?.let { "image/png" }

    override fun query(
        uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?
    ): MatrixCursor? {
        val png = SharedCopies.find(uri) ?: return null
        val allowed = listOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val columns = projection?.filter { it in allowed } ?: allowed
        return MatrixCursor(columns.toTypedArray(), 1).apply {
            val row = newRow()
            for (column in columns) row.add(if (column == OpenableColumns.SIZE) png.size else "JustEnough.png")
        }
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r" || SharedCopies.find(uri) == null) throw FileNotFoundException()
        val storage = requireNotNull(context?.getSystemService(StorageManager::class.java))
        // 接收方可能先读缩略图再重新打开或随机跳转读取正文，在已打开句柄的每次读取中也复核过期状态。
        val callback = object : ProxyFileDescriptorCallback() {
            private fun current() = SharedCopies.find(uri) ?: throw ErrnoException("read", OsConstants.ENOENT)
            override fun onGetSize() = current().size.toLong()
            override fun onRead(offset: Long, size: Int, data: ByteArray) = current().read(offset, size, data)
            override fun onRelease() = Unit
        }
        return storage.openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, callback, reader)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int =
        throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
        throw UnsupportedOperationException()
}
