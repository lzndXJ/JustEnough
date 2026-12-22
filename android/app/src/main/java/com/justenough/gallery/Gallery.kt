package com.justenough.gallery

import android.content.ContentResolver
import android.content.ContentValues
import android.os.Environment
import android.provider.MediaStore
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.util.UUID

// 在 Dispatchers.IO 中执行。新纪录保持 IS_PENDING 私有状态，直至逐字节回读核对 SHA-256 摘要一致后才向系统相册发布。
internal suspend fun saveCopy(resolver: ContentResolver, png: PngTransfer) {
    val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, "JustEnough-${UUID.randomUUID()}.png")
        put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/JustEnough/")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = checkNotNull(resolver.insert(collection, values))
    var published = false
    try {
        checkNotNull(resolver.openOutputStream(uri, "w")).use { png.writeTo(it) }
        currentCoroutineContext().ensureActive()
        checkNotNull(resolver.openInputStream(uri)).use { png.verifySaved(it) }
        currentCoroutineContext().ensureActive()
        val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        check(resolver.update(uri, ready, null, null) == 1)
        published = true
    } finally {
        if (!published) resolver.delete(uri, null, null)
    }
}
