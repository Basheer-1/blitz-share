package com.example.blitzshare

import org.json.JSONObject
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

internal sealed class TransferReceiveResult {
    data class Published(val location: String) : TransferReceiveResult()
    object Rejected : TransferReceiveResult()
    object BatchComplete : TransferReceiveResult()
}

/**
 * Streaming file protocol over SecureRecordChannel.
 *
 * The receiver's approval callback must accept before any bytes are written.
 * Partial files remain in app-private storage and are published only after SHA-256 passes.
 */
internal object TransferStream {
    private const val CHUNK_BYTES = 256 * 1024
    private const val FRAME_CHUNK: Byte = 1
    private const val FRAME_COMPLETE: Byte = 2

    fun sendBatchComplete(channel: SecureRecordChannel) {
        channel.sendRecord(JSONObject().put("type", "batch_complete")
            .toString().toByteArray(StandardCharsets.UTF_8))
    }

    fun sendFile(
        channel: SecureRecordChannel,
        source: File,
        onProgress: (TransferProgress) -> Unit = {}
    ) {
        require(source.isFile && source.canRead()) { "Selected file cannot be read" }
        val total = source.length()
        val digest = sha256(source)
        // Stable ID lets a retry of the same file reuse its partial receive checkpoint.
        val transferId = UUID.nameUUIDFromBytes("${channel.localDeviceId}:${source.name}:$total:$digest".toByteArray(StandardCharsets.UTF_8)).toString()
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
        if (decision.optString("type") == "file_reject") throw IllegalStateException("Receiver declined the file")
        require(decision.optString("type") == "file_accept" &&
            decision.optString("transferId") == transferId) { "Receiver returned an invalid response" }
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
     * Receives one file offer, a rejection, or an end-of-batch marker.
     * Return false from onOffer to reject. Partial data remains app-private
     * when the socket drops unexpectedly and is resumed on a later attempt.
     */
    fun receiveFile(
        channel: SecureRecordChannel,
        partialDirectory: File,
        onOffer: (TransferOffer) -> Boolean,
        publishFile: (File, String) -> String,
        onProgress: (TransferProgress) -> Unit = {}
    ): TransferReceiveResult {
        val offerJson = JSONObject(String(channel.receiveRecord(), StandardCharsets.UTF_8))
        if (offerJson.optString("type") == "batch_complete") return TransferReceiveResult.BatchComplete
        require(offerJson.optString("type") == "file_offer") { "Expected a file offer" }
        val id = offerJson.optString("transferId")
        val rawName = offerJson.optString("fileName")
        val size = offerJson.optLong("fileSize", -1)
        val expectedHash = offerJson.optString("sha256")
        require(runCatching { UUID.fromString(id) }.isSuccess) { "Invalid transfer identifier" }
        require(rawName.isNotBlank() && rawName.length <= 255 && rawName != "." && rawName != ".." &&
            !rawName.contains('/') && !rawName.contains('\\') && rawName.none { it.code < 32 }) {
            "Unsafe file name"
        }
        require(size >= 0 && expectedHash.matches(Regex("[a-fA-F0-9]{64}"))) { "Invalid file metadata" }
        val offer = TransferOffer(id, rawName, size, expectedHash.lowercase())
        if (!onOffer(offer)) {
            channel.sendRecord(JSONObject().put("type", "file_reject")
                .put("transferId", id).toString().toByteArray(StandardCharsets.UTF_8))
            return TransferReceiveResult.Rejected
        }

        if (!partialDirectory.exists() && !partialDirectory.mkdirs()) {
            throw IllegalStateException("Could not create the private transfer checkpoint directory")
        }
        require(partialDirectory.isDirectory && partialDirectory.canWrite()) {
            "Private transfer checkpoint directory is not writable"
        }
        val partial = File(partialDirectory, ".blitzshare-$id.part")
        require(partial.canonicalFile.parentFile == partialDirectory.canonicalFile) {
            "Invalid partial file path"
        }
        var offset = if (partial.isFile) partial.length() else 0L
        if (offset > size) {
            partial.delete()
            offset = 0
        }
        val prefixHash = if (offset == 0L) emptySha256() else sha256Prefix(partial, offset)
        channel.sendRecord(JSONObject().apply {
            put("type", "file_accept")
            put("transferId", id)
            put("resumeOffset", offset)
            put("prefixSha256", prefixHash)
        }.toString().toByteArray(StandardCharsets.UTF_8))

        var received = offset
        FileOutputStream(partial, offset > 0).use { output ->
            try {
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
                    if (received % (4L * 1024 * 1024) < chunk.size) {
                        output.flush()
                        output.fd.sync()
                    }
                    onProgress(TransferProgress(id, received, size))
                }
            } finally {
                // Persist the last partial checkpoint even if the socket is interrupted.
                output.flush()
                output.fd.sync()
            }
        }
        require(received == size) { "Received file size does not match the offer" }
        require(sha256(partial) == offer.sha256) { "SHA-256 verification failed" }

        val publishedLocation = publishFile(partial, rawName)
        require(publishedLocation.isNotBlank()) { "Downloads publishing returned no location" }
        partial.delete()
        channel.sendRecord(JSONObject().apply {
            put("type", "file_complete")
            put("transferId", id)
            put("verified", true)
            put("location", publishedLocation)
        }.toString().toByteArray(StandardCharsets.UTF_8))
        return TransferReceiveResult.Published(publishedLocation)
    }

    private fun sha256(file: File): String = FileInputStream(file).use { input ->
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            digest.update(buffer, 0, count)
        }
        digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun sha256Prefix(file: File, length: Long): String = if (length == 0L) {
        emptySha256()
    } else {
        FileInputStream(file).use { input -> sha256Prefix(input, length) }
    }

    private fun emptySha256(): String = MessageDigest.getInstance("SHA-256")
        .digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }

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
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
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
