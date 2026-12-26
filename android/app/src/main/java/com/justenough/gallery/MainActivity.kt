package com.justenough.gallery

import android.annotation.SuppressLint
import android.content.Intent
import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.IOException

private const val ORIGIN = "https://appassets.androidplatform.net"

class MainActivity : ComponentActivity() {
    private var page: WebView? = null
    private var bridge: GalleryBridge? = null
    private var ocr: NativeOcrBridge? = null
    private var chooser: ValueCallback<Array<Uri>>? = null
    private val picker = registerForActivityResult(PickVisualMedia()) { uri ->
        val callback = chooser ?: return@registerForActivityResult
        chooser = null
        val selected = uri?.takeIf { isExternalImage(it) }
        if (uri != null && selected == null) invalidImage()
        callback.onReceiveValue(selected?.let { arrayOf(it) })
    }

    /** 兼容未实现 AndroidX WebMessageListener 边界接口的定制系统 WebView，仅允许内置同源页面调用。 */
    class NativeBridge(
        private val web: WebView,
        private val isCurrentPage: () -> Boolean,
        private val onMessage: (String) -> Unit,
    ) {
        @JavascriptInterface
        fun postMessage(data: String) {
            web.post {
                if (isCurrentPage() && web.url?.startsWith("$ORIGIN/") == true) {
                    onMessage(data)
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = FrameLayout(this)
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }

        val channel = GalleryBridge(this)
        bridge = channel
        val loader = WebViewAssetLoader.Builder().addPathHandler("/") { openAsset(it) }.build()
        val web = WebView(this)
        page = web
        root.addView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true // 仅用于保存现有的自定义用途模板名称与字段类型配置，不写入图片或识别正文。
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
        }
        web.isSaveEnabled = false
        web.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                ocr?.newPage()
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val url = request.url
                if (url.scheme == "https" && url.authority == WebViewAssetLoader.DEFAULT_DOMAIN &&
                    (request.method == "GET" || request.method == "HEAD")) {
                    loader.shouldInterceptRequest(url)?.let { return it }
                }
                return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                if (chooser != null || channel.busy || params.mode != FileChooserParams.MODE_OPEN) {
                    callback.onReceiveValue(null)
                    return true
                }
                chooser = callback
                try {
                    picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
                } catch (_: Exception) {
                    chooser = null
                    callback.onReceiveValue(null)
                    invalidImage()
                }
                return true
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            val supportsArrayBuffer = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
            // 只在能校验来源与主框架的 WebView 暴露原生推理。旧版仍走包内 Web 引擎。
            val nativeOcr = NativeOcrBridge(this, supportsArrayBuffer)
            ocr = nativeOcr
            WebViewCompat.addWebMessageListener(web, "JustEnoughOcr", setOf(ORIGIN)) { _, msg, origin, main, reply ->
                if (main && page === web && origin.scheme == "https" && origin.authority == WebViewAssetLoader.DEFAULT_DOMAIN) {
                    if (msg.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                        msg.arrayBuffer?.let(nativeOcr::bytes)
                    } else {
                        msg.data?.let { nativeOcr.text(it, reply::postMessage) }
                    }
                }
            }
            WebViewCompat.addWebMessageListener(web, "JustEnoughAndroid", setOf(ORIGIN)) { _, message, origin, main, reply ->
                if (main && origin.scheme == "https" && origin.authority == WebViewAssetLoader.DEFAULT_DOMAIN) {
                    val sender = object : MessageSender {
                        override val binary = supportsArrayBuffer
                        override fun sendText(text: String) = reply.postMessage(text)
                        override fun sendBytes(bytes: ByteArray) {
                            if (supportsArrayBuffer) reply.postMessage(bytes)
                            else reply.postMessage("B:" + Base64.encodeToString(bytes, Base64.NO_WRAP))
                        }
                    }
                    if (message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                        channel.handleBytes(requireNotNull(message.arrayBuffer), sender)
                    } else {
                        channel.handleText(requireNotNull(message.data), sender)
                    }
                }
            }
        } else {
            val sender = object : MessageSender {
                override val binary = false
                override fun sendText(text: String) {
                    if (page === web && web.url?.startsWith("$ORIGIN/") == true) {
                        web.evaluateJavascript(
                            "window.JustEnoughAndroid&&window.JustEnoughAndroid.onmessage&&" +
                                "window.JustEnoughAndroid.onmessage({data:${JSONObject.quote(text)}})",
                            null
                        )
                    }
                }
                override fun sendBytes(bytes: ByteArray) =
                    sendText("B:" + Base64.encodeToString(bytes, Base64.NO_WRAP))
            }
            web.addJavascriptInterface(
                NativeBridge(web, { page === web }, { data -> channel.handleText(data, sender) }),
                "JustEnoughNative"
            )
        }
        onBackPressedDispatcher.addCallback(this) {
            if (!channel.back()) finish()
        }
        if (state == null) acceptShare(intent)
        web.loadUrl("$ORIGIN/")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        acceptShare(intent)
    }

    private fun acceptShare(source: Intent) {
        if (source.action != Intent.ACTION_SEND) return
        val uri = runCatching {
            val clip = source.clipData
            require(clip == null || clip.itemCount == 1)
            val stream = IntentCompat.getParcelableExtra(source, Intent.EXTRA_STREAM, Uri::class.java)
            val item = clip?.getItemAt(0)?.uri
            require(stream == null || item == null || stream == item)
            val selected = requireNotNull(stream ?: item)
            require(isExternalImage(selected))
            selected
        }.getOrNull()
        // 重建 Activity 时不再重放上一次从外部传入的分享图片。
        setIntent(Intent(Intent.ACTION_MAIN))
        if (uri == null || chooser != null || bridge?.offer(uri) != true) invalidImage()
    }

    private fun isExternalImage(uri: Uri): Boolean {
        if (uri.scheme != "content") return false
        val host = uri.authority?.substringAfterLast('@')?.lowercase() ?: return false
        val self = packageName.lowercase()
        return host.isNotBlank() && host != self && !host.startsWith("$self.")
    }

    private fun invalidImage() {
        Toast.makeText(this, "无法导入，请完成当前操作后选择一张 JPEG 或 PNG。", Toast.LENGTH_SHORT).show()
    }

    private fun openAsset(relative: String): WebResourceResponse? {
        val path = relative.ifEmpty { "index.html" }
        if (path.contains("..") || path.startsWith('/') || path.contains('\\')) return null
        val mime = when (path.substringAfterLast('.')) {
            "html" -> "text/html"
            "js", "mjs" -> "text/javascript"
            "css" -> "text/css"
            "svg" -> "image/svg+xml"
            "webp" -> "image/webp"
            "wasm" -> "application/wasm"
            "gz", "tar" -> "application/octet-stream"
            else -> return null
        }
        val file = if (path.endsWith(".gz")) path.dropLast(3) + ".bin" else path
        return try {
            val headers = mapOf(
                "X-Content-Type-Options" to "nosniff",
                "Content-Security-Policy" to ("default-src 'self'; script-src 'self' 'unsafe-eval'; " +
                    "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; " +
                    "connect-src 'self' blob: data:; frame-src 'none'; object-src 'none'; base-uri 'none'")
            )
            WebResourceResponse(mime, if (mime.startsWith("text/")) "UTF-8" else null,
                200, "OK", headers, assets.open("web/$file"))
        } catch (_: IOException) {
            null
        }
    }

    override fun onStart() {
        super.onStart()
        ocr?.resume()
    }

    override fun onStop() {
        ocr?.suspendWork(background = true, picking = chooser != null)
        super.onStop()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN && chooser != null) return
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) ocr?.suspendWork(background = false)
    }

    override fun onDestroy() {
        ocr?.close()
        ocr = null
        chooser?.onReceiveValue(null)
        chooser = null
        bridge?.close()
        bridge = null
        page?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        page = null
        super.onDestroy()
    }
}
