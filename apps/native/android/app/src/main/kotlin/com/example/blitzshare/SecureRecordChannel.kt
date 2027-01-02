package com.example.blitzshare

import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.Socket
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Encrypted record channel for an already-established Wi-Fi Direct TCP socket.
 *
 * Uses ephemeral P-256 ECDH, HKDF-SHA256 and AES-256-GCM. This provides
 * confidentiality and record integrity, but deliberately does NOT claim
 * peer identity authentication: without a trusted key/pairing step, an
 * active first-contact MITM remains possible.
 */
internal class SecureRecordChannel private constructor(
    private val input: DataInputStream,
    private val output: DataOutputStream,
    private val sendKey: ByteArray,
    private val receiveKey: ByteArray,
    private val sendPrefix: ByteArray,
    private val receivePrefix: ByteArray
) : Closeable {
    private var sendCounter = 0L
    private var receiveCounter = 0L
    private val sendLock = Any()
    private val receiveLock = Any()

    fun sendRecord(payload: ByteArray) {
        require(payload.size <= MAX_RECORD_BYTES) { "Record exceeds the 1 MiB limit" }
        synchronized(sendLock) {
            check(sendCounter >= 0 && sendCounter < Long.MAX_VALUE) { "Send nonce space exhausted" }
            val nonce = nonce(sendPrefix, sendCounter++)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(sendKey, "AES"), GCMParameterSpec(128, nonce))
            val encrypted = cipher.doFinal(payload)
            output.writeInt(encrypted.size)
            output.write(encrypted)
            output.flush()
        }
    }

    fun receiveRecord(): ByteArray {
        synchronized(receiveLock) {
            check(receiveCounter >= 0 && receiveCounter < Long.MAX_VALUE) { "Receive nonce space exhausted" }
            val size = input.readInt()
            require(size in TAG_BYTES..(MAX_RECORD_BYTES + TAG_BYTES)) { "Invalid encrypted record length" }
            val encrypted = ByteArray(size)
            input.readFully(encrypted)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(receiveKey, "AES"),
                GCMParameterSpec(128, nonce(receivePrefix, receiveCounter++)))
            return cipher.doFinal(encrypted)
        }
    }

    override fun close() {
        runCatching { input.close() }
        runCatching { output.close() }
    }

    companion object {
        private const val MAX_RECORD_BYTES = 1024 * 1024
        private const val TAG_BYTES = 16
        private const val PUBLIC_KEY_LIMIT = 512
        private const val NONCE_BYTES = 32
        private val random = SecureRandom()

        fun establish(socket: Socket, isServer: Boolean): SecureRecordChannel {
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            val generator = KeyPairGenerator.getInstance("EC")
            generator.initialize(java.security.spec.ECGenParameterSpec("secp256r1"))
            val localKeyPair = generator.generateKeyPair()
            val localNonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
            val publicBytes = localKeyPair.public.encoded
            require(publicBytes.size <= PUBLIC_KEY_LIMIT)

            // Both sides write first, then read, avoiding a role-dependent deadlock.
            output.writeInt(publicBytes.size)
            output.write(publicBytes)
            output.write(localNonce)
            output.flush()

            val remoteKeyLength = input.readInt()
            require(remoteKeyLength in 1..PUBLIC_KEY_LIMIT) { "Invalid ECDH public key length" }
            val remotePublicBytes = ByteArray(remoteKeyLength)
            input.readFully(remotePublicBytes)
            val remoteNonce = ByteArray(NONCE_BYTES)
            input.readFully(remoteNonce)

            val remotePublic = KeyFactory.getInstance("EC")
                .generatePublic(X509EncodedKeySpec(remotePublicBytes))
            val agreement = KeyAgreement.getInstance("ECDH")
            agreement.init(localKeyPair.private)
            agreement.doPhase(remotePublic, true)
            val sharedSecret = agreement.generateSecret()

            val serverNonce = if (isServer) localNonce else remoteNonce
            val clientNonce = if (isServer) remoteNonce else localNonce
            val salt = MessageDigest.getInstance("SHA-256").digest(serverNonce + clientNonce)
            val material = hkdf(sharedSecret, salt, "BlitzShare secure records v1".toByteArray(), 72)
            sharedSecret.fill(0)

            val serverToClientKey = material.copyOfRange(0, 32)
            val clientToServerKey = material.copyOfRange(32, 64)
            val serverPrefix = material.copyOfRange(64, 68)
            val clientPrefix = material.copyOfRange(68, 72)
            material.fill(0)

            return if (isServer) {
                SecureRecordChannel(input, output, serverToClientKey, clientToServerKey, serverPrefix, clientPrefix)
            } else {
                SecureRecordChannel(input, output, clientToServerKey, serverToClientKey, clientPrefix, serverPrefix)
            }
        }

        private fun nonce(prefix: ByteArray, counter: Long): ByteArray =
            ByteBuffer.allocate(12).put(prefix).putLong(counter).array()

        private fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(salt, "HmacSHA256"))
            val prk = mac.doFinal(ikm)
            val result = ByteArray(length)
            var previous = ByteArray(0)
            var offset = 0
            var block = 1
            while (offset < length) {
                mac.init(SecretKeySpec(prk, "HmacSHA256"))
                mac.update(previous)
                mac.update(info)
                mac.update(block.toByte())
                previous = mac.doFinal()
                val count = minOf(previous.size, length - offset)
                System.arraycopy(previous, 0, result, offset, count)
                offset += count
                block++
            }
            prk.fill(0)
            previous.fill(0)
            return result
        }
    }
}
