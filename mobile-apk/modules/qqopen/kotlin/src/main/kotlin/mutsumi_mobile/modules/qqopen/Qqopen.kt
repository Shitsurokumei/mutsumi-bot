package mutsumi_mobile.modules.qqopen

import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import dev.mygo.*

// The implementation of package qqopen on Android: saves the login QR into
// the photo album, and opens mobile QQ's QR scanner so the same phone can scan
// the saved QR from the album.

fun makeQQ(): QQ = AndroidQQ()

private const val QQ_PACKAGE = "com.tencent.mobileqq"

private class AndroidQQ : QQ {
    override fun saveImage(name: String, png: ByteArray): String {
        val ctx = Native.context
        val resolver = ctx.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Mutsumi")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("相册写入失败")
        try {
            val out = resolver.openOutputStream(uri) ?: throw IllegalStateException("相册写入失败")
            out.use { it.write(png) }
        } catch (e: Exception) {
            try { resolver.delete(uri, null, null) } catch (_: Exception) {}
            throw e
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val done = ContentValues()
            done.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, done, null, null)
        }
        return name
    }

    override fun openScanner() {
        val ctx = Native.context
        if (!installed()) {
            throw IllegalStateException("手机上没有装 QQ")
        }
        // 先试 QQ 扫一扫自己的页面，不同版本 scheme 可能不同，失败就打开 QQ 主页
        val schemes = listOf(
            "mqqapi://qrcode/scan_qrcode?version=1&src_type=app",
            "mqq://",
        )
        for (u in schemes) {
            try {
                val i = Intent(Intent.ACTION_VIEW, Uri.parse(u))
                    .setPackage(QQ_PACKAGE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(i)
                return
            } catch (_: Exception) {
                // 换下一个
            }
        }
        val launch = ctx.packageManager.getLaunchIntentForPackage(QQ_PACKAGE)
            ?: throw IllegalStateException("打不开 QQ")
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(launch)
    }

    override fun installed(): Boolean {
        val ctx = Native.context
        return try {
            ctx.packageManager.getPackageInfo(QQ_PACKAGE, 0) != null
        } catch (_: Exception) {
            false
        }
    }

    override fun openURL(url: String) {
        val ctx = Native.context
        try {
            val i = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
        } catch (e: Exception) {
            throw IllegalStateException("打不开浏览器：" + e.message)
        }
    }
}