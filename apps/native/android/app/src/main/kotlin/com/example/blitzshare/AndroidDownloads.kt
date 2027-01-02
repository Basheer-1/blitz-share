package com.example.blitzshare

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

internal object AndroidDownloads {
    private const val SUBDIRECTORY = "Download/BlitzShare"

    /** Publishes a verified temporary file into the user's public Downloads folder. */
    fun publish(context: Context, source: File, requestedName: String): String {
        require(source.isFile && source.canRead()) { "Verified temporary file is unavailable" }
        return if (Build.VERSION.SDK_INT >= 29) {
            publishMediaStore(context, source, requestedName)
        } else {
            publishLegacy(context, source, requestedName)
        }
    }

    private fun publishMediaStore(context: Context, source: File, requestedName: String): String {
        val resolver = context.contentResolver
        val name = uniqueMediaStoreName(context, requestedName)
        val extension = name.substringAfterLast('.', "")
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.lowercase())
            ?: "application/octet-stream"
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, SUBDIRECTORY)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Android could not create a Downloads entry")
        try {
            val output = resolver.openOutputStream(uri, "w")
                ?: throw IllegalStateException("Android could not open the Downloads entry")
            FileInputStream(source).use { input -> output.use { input.copyTo(it) } }
            val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            resolver.update(uri, ready, null, null)
            return uri.toString()
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
    }

    private fun uniqueMediaStoreName(context: Context, requested: String): String {
        val base = requested.substringBeforeLast('.', requested)
        val extension = requested.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        val projection = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME)
        val selection = "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.DISPLAY_NAME}=?"
        fun exists(name: String): Boolean = context.contentResolver.query(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection,
            arrayOf("$SUBDIRECTORY/", name), null
        )?.use { it.moveToFirst() } ?: false
        var candidate = requested
        var index = 1
        while (exists(candidate)) {
            candidate = "$base ($index)$extension"
            index++
        }
        return candidate
    }

    @Suppress("DEPRECATION")
    private fun publishLegacy(context: Context, source: File, requested: String): String {
        val directory = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "BlitzShare")
        if (!directory.exists() && !directory.mkdirs()) {
            throw IllegalStateException("Could not create the public Downloads/BlitzShare folder")
        }
        val base = requested.substringBeforeLast('.', requested)
        val extension = requested.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        var target = File(directory, requested)
        var index = 1
        while (target.exists()) {
            target = File(directory, "$base ($index)$extension")
            index++
        }
        FileInputStream(source).use { input ->
            FileOutputStream(target).use { output -> input.copyTo(output); output.fd.sync() }
        }
        MediaScannerConnection.scanFile(context, arrayOf(target.absolutePath), null, null)
        return target.absolutePath
    }
}
