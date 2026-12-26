package com.justenough.gallery

import android.content.res.AssetManager
import android.graphics.*
import android.os.ParcelFileDescriptor
import com.justenough.gallery.ocr.Paddle
import com.justenough.gallery.ocr.PaddleModels
import org.opencv.android.Utils
import org.opencv.core.Mat
import org.opencv.imgproc.Imgproc
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

internal class AndroidModels(private val assets: AssetManager) : PaddleModels.Assets {
    override fun open(path: String) = assets.open(path)

    override fun map(path: String, offset: Long, size: Int): ByteBuffer =
        assets.openFd(path).use { asset ->
            require(offset >= 0 && size > 0 && offset <= asset.length - size)
            // 用完整 APK 的独立描述符，避免部分 Android 版本的有界通道再次叠加资源偏移。
            ParcelFileDescriptor.AutoCloseInputStream(ParcelFileDescriptor.dup(asset.fileDescriptor)).use { input ->
                input.channel.map(FileChannel.MapMode.READ_ONLY, asset.startOffset + offset, size.toLong())
            }
        }
}

/** ImageDecoder 与网页一样应用 EXIF 方向。最终宽高不符时绝不回传另一坐标系的文字框。 */
internal class AndroidImage private constructor(private val bitmap: Bitmap) : Paddle.Image, AutoCloseable {
    companion object {
        fun decode(bytes: ByteArray, width: Int, height: Int): AndroidImage {
            require(bytes.size in 1..OcrInput.LIMIT)
            val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
            val bitmap = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                require(info.mimeType == "image/jpeg" || info.mimeType == "image/png")
                val size = info.size
                require(OcrInput.validSize(size.width, size.height))
                require((size.width == width && size.height == height) ||
                    (size.width == height && size.height == width))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            }
            if (bitmap.width != width || bitmap.height != height) {
                bitmap.recycle()
                throw IllegalArgumentException("INVALID_SIZE")
            }
            return AndroidImage(bitmap)
        }
    }

    override fun width() = bitmap.width
    override fun height() = bitmap.height
    override fun close() = bitmap.recycle()

    override fun render(x: Int, y: Int, w: Int, h: Int, width: Int, height: Int): Mat {
        val tile = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val rgba = Mat()
        val bgr = Mat()
        try {
            val canvas = Canvas(tile)
            canvas.drawColor(Color.WHITE)
            canvas.drawBitmap(bitmap, Rect(x, y, x + w, y + h), Rect(0, 0, width, height),
                Paint(Paint.FILTER_BITMAP_FLAG))
            Utils.bitmapToMat(tile, rgba)
            Imgproc.cvtColor(rgba, bgr, Imgproc.COLOR_RGBA2BGR)
            return bgr
        } catch (e: Throwable) {
            bgr.release()
            throw e
        } finally {
            rgba.release()
            tile.recycle()
        }
    }
}
