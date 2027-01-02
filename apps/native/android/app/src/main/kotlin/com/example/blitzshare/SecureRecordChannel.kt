package com.example.blitzshare

import android.util.Base64
import org.json.JSONObject
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Encrypted record channel with signed ephemeral ECDH.
 *
 * Device signing keys are persistent Android Keystore keys. The peer public
 * key is pinned on first use (TOFU), so later key substitution is rejected.
 * First-contact MITM remains possible unless users compare fingerprints out
 * of band; no PIN or numeric pairing code is required.
 */
internal class SecureRecordChannel private constructor(
    private val input: DataInputStream,
    private val output: DataOutputStream,
    private val sendKey: ByteArray,
    private val receiveKey: ByteArray,
    private val sendPrefix: ByteArray,
    private val receivePrefix: ByteArray,
    val localDeviceId: String,
    val peerDeviceId: String,
    val peerDeviceName: String,
    val peerFingerprint: String,
    val firstContact: Boolean
) : Closeable {
    private var sendCounter = 0L
    private var receiveCounter = 0L
    private val sendLock = Any()
    private val receiveLock = Any()

    data class Established(
        val channel: SecureRecordChannel,
        val peerDeviceId: String,
        val peerDeviceName: String,
        val peerFingerprint: String,
        val firstContact: Boolean,
        val selectedTransport: String
    )

    fun sendRecord(payload: ByteArray) {
        require(payload.size <= MAX_RECORD_BYTES) { "Record exceeds the 1 MiB limit" }
        synchronized(sendLock) {
            check(sendCounter < Long.MAX_VALUE) { "Send nonce space exhausted" }
            val encrypted = encrypt(payload, sendKey, nonce(sendPrefix, sendCounter++))
            output.writeInt(encrypted.size)
            output.write(encrypted)
            output.flush()
        }
    }

    fun receiveRecord(): ByteArray {
        synchronized(receiveLock) {
            check(receiveCounter < Long.MAX_VALUE) { "Receive nonce space exhausted" }
            val size = input.readInt()
            require(size in TAG_BYTES..(MAX_RECORD_BYTES + TAG_BYTES)) {
                "Invalid encrypted record length"
            }
            val encrypted = ByteArray(size)
            input.readFully(encrypted)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                SecretKeySpec(receiveKey, "AES"),
                GCMParameterSpec(128, nonce(receivePrefix, receiveCounter++))
            )
            return cipher.doFinal(encrypted)
        }
    }

    override fun close() {
        runCatching { input.close() }
        runCatching { output.close() }
        sendKey.fill(0)
        receiveKey.fill(0)
        sendPrefix.fill(0)
        receivePrefix.fill(0)
    }

    companion object {
        private const val PROTOCOL = "blitzshare/2"
        private const val MAX_RECORD_BYTES = 1024 * 1024
        private const val TAG_BYTES = 16
        private const val PUBLIC_KEY_LIMIT = 1024
        private const val IDENTITY_PACKET_LIMIT = 8192
        private const val NONCE_BYTES = 32
        private val random = SecureRandom()

        fun establish(
            socket: Socket,
            isServer: Boolean,
            identity: DeviceIdentityStore,
            localDeviceName: String
        ): Established {
            val input = DataInputStream(socket.getInputStream())
            val output = DataOutputStream(socket.getOutputStream())
            val generator = KeyPairGenerator.getInstance("EC")
            generator.initialize(ECGenParameterSpec("secp256r1"))
            val ephemeralPair = generator.generateKeyPair()
            val localEphemeral = ephemeralPair.public.encoded
            require(localEphemeral.size <= PUBLIC_KEY_LIMIT)
            val localNonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
            val localRole = if (isServer) "server" else "client"
            val localName = localDeviceName.ifBlank { "Android device" }.take(128)
            val localIdentityPublic = identity.publicKeyEncoded
            val localId = identity.deviceId
            val signedPayload = signedPayload(
                PROTOCOL, localRole, localId, localName, localEphemeral, localNonce, true, false
            )
            val localSignature = identity.sign(signedPayload)
            val localPacket = JSONObject().apply {
                put("protocol", PROTOCOL)
                put("role", localRole)
                put("deviceId", localId)
                put("deviceName", localName)
                put("identityKey", encode(localIdentityPublic))
                put("ephemeralKey", encode(localEphemeral))
                put("nonce", encode(localNonce))
                put("signature", encode(localSignature))
                put("wifiDirect", true)
                put("wifiAware", false)
            }.toString().toByteArray(StandardCharsets.UTF_8)
            require(localPacket.size <= IDENTITY_PACKET_LIMIT)

            // Symmetric write-then-read exchange avoids client/server deadlock.
            output.writeInt(localPacket.size)
            output.write(localPacket)
            output.flush()

            val remotePacketSize = input.readInt()
            require(remotePacketSize in 1..IDENTITY_PACKET_LIMIT) {
                "Invalid signed identity packet size"
            }
            val remotePacketBytes = ByteArray(remotePacketSize)
            input.readFully(remotePacketBytes)
            val remotePacket = JSONObject(String(remotePacketBytes, StandardCharsets.UTF_8))
            require(remotePacket.optString("protocol") == PROTOCOL) {
                "Nearby device uses an unsupported BlitzShare protocol"
            }
            val expectedRemoteRole = if (isServer) "client" else "server"
            require(remotePacket.optString("role") == expectedRemoteRole) {
                "Nearby device presented an invalid session role"
            }
            val remoteId = remotePacket.getString("deviceId")
            val remoteName = remotePacket.getString("deviceName").take(128)
            require(remoteName.isNotBlank()) { "Nearby device name is missing" }
            val remoteIdentityKey = decode(remotePacket.getString("identityKey"), PUBLIC_KEY_LIMIT)
            val remoteEphemeral = decode(remotePacket.getString("ephemeralKey"), PUBLIC_KEY_LIMIT)
            val remoteNonce = decode(remotePacket.getString("nonce"), NONCE_BYTES)
            val remoteSignature = decode(remotePacket.getString("signature"), 256)
            require(remoteNonce.size == NONCE_BYTES)
            val remoteSignedPayload = signedPayload(
                PROTOCOL, expectedRemoteRole, remoteId, remoteName, remoteEphemeral, remoteNonce,
                remotePacket.optBoolean("wifiDirect"), remotePacket.optBoolean("wifiAware")
            )
            identity.verify(remoteIdentityKey, remoteSignedPayload, remoteSignature)
            require(remoteId != identity.deviceId) { "A device cannot connect to itself" }
            val firstContact = identity.trustRemote(remoteId, remoteIdentityKey)

            val selectedTransport = NativeCore.negotiateTransport(
                localWifiDirect = true,
                localWifiAware = false,
                remoteWifiDirect = remotePacket.optBoolean("wifiDirect"),
                remoteWifiAware = remotePacket.optBoolean("wifiAware")
            )
            require(selectedTransport != "none") {
                "No mutually supported direct transport was negotiated"
            }
            require(selectedTransport == "wifi_direct") {
                "The negotiated transport does not match the active Wi-Fi Direct link"
            }

            val remotePublic = KeyFactory.getInstance("EC")
                .generatePublic(X509EncodedKeySpec(remoteEphemeral))
            val agreement = KeyAgreement.getInstance("ECDH")
            agreement.init(ephemeralPair.private)
            agreement.doPhase(remotePublic, true)
            val sharedSecret = agreement.generateSecret()

            val serverNonce = if (isServer) localNonce else remoteNonce
            val clientNonce = if (isServer) remoteNonce else localNonce
            val serverEphemeral = if (isServer) localEphemeral else remoteEphemeral
            val clientEphemeral = if (isServer) remoteEphemeral else localEphemeral
            val salt = MessageDigest.getInstance("SHA-256").digest(
                serverNonce + clientNonce + serverEphemeral + clientEphemeral
            )
            val material = hkdf(
                sharedSecret, salt, "BlitzShare signed secure records v2".toByteArray(), 72
            )
            sharedSecret.fill(0)

            val serverToClientKey = material.copyOfRange(0, 32)
            val clientToServerKey = material.copyOfRange(32, 64)
            val serverPrefix = material.copyOfRange(64, 68)
            val clientPrefix = material.copyOfRange(68, 72)
            material.fill(0)

            val fingerprint = identity.fingerprint(remoteIdentityKey)
            val channel = if (isServer) {
                SecureRecordChannel(
                    input, output, serverToClientKey, clientToServerKey,
                    serverPrefix, clientPrefix, identity.deviceId, remoteId, remoteName, fingerprint, firstContact
                )
            } else {
                SecureRecordChannel(
                    input, output, clientToServerKey, serverToClientKey,
                    clientPrefix, serverPrefix, identity.deviceId, remoteId, remoteName, fingerprint, firstContact
                )
            }
            return Established(channel, remoteId, remoteName, fingerprint, firstContact, selectedTransport)
        }

        private fun signedPayload(
            protocol: String,
            role: String,
            deviceId: String,
            deviceName: String,
            ephemeralKey: ByteArray,
            nonce: ByteArray,
            wifiDirect: Boolean,
            wifiAware: Boolean
        ): ByteArray = listOf(
            protocol, role, deviceId, deviceName, encode(ephemeralKey), encode(nonce),
            wifiDirect.toString(), wifiAware.toString()
        ).joinToString("|").toByteArray(StandardCharsets.UTF_8)

        private fun encode(value: ByteArray): String = Base64.encodeToString(value, Base64.NO_WRAP)

        private fun decode(value: String, maxBytes: Int): ByteArray {
            require(value.length <= maxBytes * 2) { "Identity field exceeds size limit" }
            return Base64.decode(value, Base64.NO_WRAP).also {
                require(it.size <= maxBytes) { "Identity field exceeds size limit" }
            }
        }

        private fun encrypt(payload: ByteArray, key: ByteArray, nonce: ByteArray): ByteArray {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            return cipher.doFinal(payload)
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
