package com.blitzshare

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID

internal data class TransferOffer(
    val transferId: String,
    val fileName: String,
    val fileSize: Long,
    val sha256: String
)

internal data class TransferProgress(
    val transferId: String,
    val transferredBytes: Long,
    val totalBytes: Long
)

/**
 * Streaming file protocol over SecureRecordChannel.
 *
 * The receiver's approval callback must return a destination directory only
 * after the user accepts. Bytes are never written before that callback.
 * Partial files are retained for resume and only renamed after SHA-256 passes.
 */
internal object TransferStream {
    private const val CHUNK_BYTES = 256 * 1024
    private const val FRAME_CHUNK: Byte = 1
    private const val FRAME_COMPLETE: Byte = 2

    fun sendFile(
        channel: SecureRecordChannel,
        source: File,
        onProgress: (TransferProgress) -> Unit = {}
    ) {
        require(source.isFile && source.canRead()) { "Selected file cannot be read" }
        val transferId = UUID.randomUUID().toString()
        val total = source.length()
        val digest = sha256(source)
        val offer = JSONObject().apply {
            put("type", "file_offer")
            put("transferId", transferId)
            put("fileName", source.name)
            put("fileSize", total)
            put("sha256", digest)
            put("chunkSize", CHUNK_BYTES)
        }
        channel.sendRecord(offer.toString().toByteArray(StandardCharsets.UTF_8))

        val decision = JSONObject(String(channel.receiveRecord(), StandardCharsets.UTF_8))
        require(decision.optString("type") == "file_accept" &&
            decision.optString("transferId") == transferId) { "Receiver rejected or returned an invalid response" }
        val offset = decision.optLong("resumeOffset", -1)
        require(offset in 0..total) { "Receiver requested an invalid resume offset" }
        require(decision.optString("prefixSha256") == sha256Prefix(source, offset)) {
            "Resume checkpoint does not match the selected source file"
        }

        var sent = offset
        FileInputStream(source).use { input ->
            skipFully(input, offset)
            val buffer = ByteArray(CHUNK_BYTES)
            while (sent < total) {
                val count = input.read(buffer, 0, minOf(buffer.size.toLong(), total - sent).toInt())
                if (count < 0) throw IllegalStateException("Source file ended unexpectedly")
                val frame = ByteBuffer.allocate(1 + 8 + count)
                    .put(FRAME_CHUNK).putLong(sent).put(buffer, 0, count).array()
                channel.sendRecord(frame)
                sent += count
                onProgress(TransferProgress(transferId, sent, total))
            }
        }

        channel.sendRecord(byteArrayOf(FRAME_COMPLETE))
        val result = JSONObject(String(channel.receiveRecord(), StandardCharsets.UTF_8))
        require(result.optString("type") == "file_complete" &&
            result.optString("transferId") == transferId &&
            result.optBoolean("verified")) { "Receiver could not verify the completed file" }
    }

    /**
     * Returns the final Downloads file. Return null from onOffer to reject.
     * A transfer's partial file is kept if the socket drops unexpectedly.
     */
    fun receiveFile(
        channel: SecureRecordChannel,
        downloadsDirectory: File,
        onOffer: (TransferOffer) -> Boolean,
        onProgress: (TransferProgress) -> Unit = {}
    ): File? {
        val offerJson = JSONObject(String(channel.receiveRecord(), StandardCharsets.UTF_8))
        require(offerJson.optString("type") == "file_offer") { "Expected a file offer" }
        val id = offerJson.optString("transferId")
        val rawName = offerJson.optString("fileName")
        val size = offerJson.optLong("fileSize", -1)
        val expectedHash = offerJson.optString("sha256")
        require(runCatching { UUID.fromString(id) }.isSuccess) { "Invalid transfer identifier" }
        require(rawName.isNotBlank() && rawName != "." && rawName != ".." &&
            !rawName.contains('/') && !rawName.contains('\\') && rawName.none { it.code < 32 }) {
            "Unsafe file name"
        }
        require(size >= 0 && expectedHash.matches(Regex("[a-fA-F0-9]{64}"))) { "Invalid file metadata" }
        val offer = TransferOffer(id, rawName, size, expectedHash.lowercase())
        if (!onOffer(offer)) {
            channel.sendRecord(JSONObject().put("type", "file_reject")
                .put("transferId", id).toString().toByteArray(StandardCharsets.UTF_8))
            return null
        }

        if (!downloadsDirectory.exists() && !downloadsDirectory.mkdirs()) {
            throw IllegalStateException("Could not create Downloads directory")
        }
        require(downloadsDirectory.isDirectory && downloadsDirectory.canWrite()) {
            "Downloads directory is not writable"
        }
        val partial = File(downloadsDirectory, ".blitzshare-$id.part")
        require(partial.canonicalFile.parentFile == downloadsDirectory.canonicalFile) {
            "Invalid partial file path"
        }
        var offset = if (partial.isFile) partial.length() else 0L
        if (offset > size) {
            partial.delete()
            offset = 0
        }
        val prefixHash = sha256Prefix(partial, offset)
        channel.sendRecord(JSONObject().apply {
            put("type", "file_accept")
            put("transferId", id)
            put("resumeOffset", offset)
            put("prefixSha256", prefixHash)
        }.toString().toByteArray(StandardCharsets.UTF_8))

        var received = offset
        FileOutputStream(partial, offset > 0).use { output ->
            while (true) {
                val frame = channel.receiveRecord()
                if (frame.size == 1 && frame[0] == FRAME_COMPLETE) break
                require(frame.size >= 10 && frame[0] == FRAME_CHUNK) { "Invalid file chunk frame" }
                val buffer = ByteBuffer.wrap(frame)
                buffer.get()
                val chunkOffset = buffer.long
                require(chunkOffset == received) { "Unexpected file chunk offset" }
                val chunk = ByteArray(buffer.remaining())
                buffer.get(chunk)
                require(received + chunk.size <= size) { "File chunk exceeds declared size" }
                output.write(chunk)
                received += chunk.size
                onProgress(TransferProgress(id, received, size))
            }
            output.fd.sync()
        }
        require(received == size) { "Received file size does not match the offer" }
        require(sha256(partial) == offer.sha256) { "SHA-256 verification failed" }

        val finalFile = uniqueDestination(downloadsDirectory, rawName)
        if (!partial.renameTo(finalFile)) {
            FileInputStream(partial).use { input ->
                FileOutputStream(finalFile).use { output -> input.copyTo(output); output.fd.sync() }
            }
            if (!partial.delete()) finalFile.delete()
        }
        channel.sendRecord(JSONObject().apply {
            put("type", "file_complete")
            put("transferId", id)
            put("verified", true)
            put("fileName", finalFile.name)
        }.toString().toByteArray(StandardCharsets.UTF_8))
        return finalFile
    }

    private fun uniqueDestination(directory: File, name: String): File {
        val base = name.substringBeforeLast('.', name)
        val extension = name.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        var candidate = File(directory, name)
        var index = 1
        while (candidate.exists()) {
            candidate = File(directory, "$base ($index)$extension")
            index++
        }
        return candidate
    }

    private fun sha256(file: File): String = FileInputStream(file).use { input ->
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            digest.update(buffer, 0, count)
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun sha256Prefix(file: File, length: Long): String = FileInputStream(file).use { input ->
        sha256Prefix(input, length)
    }

    private fun sha256Prefix(file: File, length: Long, unused: Unit = Unit): String =
        sha256Prefix(file, length)

    private fun sha256Prefix(inputFile: File, length: Long, marker: String = ""): String =
        FileInputStream(inputFile).use { sha256Prefix(it, length) }

    private fun sha256Prefix(input: java.io.InputStream, length: Long): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        var remaining = length
        while (remaining > 0) {
            val count = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
            require(count > 0) { "Resume prefix is shorter than requested" }
            digest.update(buffer, 0, count)
            remaining -= count
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun skipFully(input: java.io.InputStream, count: Long) {
        var remaining = count
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped <= 0) {
                if (input.read() < 0) throw IllegalStateException("Could not seek to resume offset")
                remaining--
            } else {
                remaining -= skipped
            }
        }
    }
}
