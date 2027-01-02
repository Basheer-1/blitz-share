package com.example.blitzshare

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.security.KeyFactory
import java.util.UUID

/**
 * Persistent per-install signing identity.
 *
 * The private key never leaves Android Keystore. Remote public keys are pinned
 * on first contact (TOFU); a changed key for the same device ID is rejected.
 * TOFU cannot detect a MITM on the very first connection.
 */
internal class DeviceIdentityStore(context: Context) {
    companion object {
        private const val KEY_ALIAS = "blitzshare.identity.signing.v1"
        private const val PREFS = "blitzshare_device_trust_v1"
        private const val DEVICE_ID_KEY = "device_id"
        private val identityLock = Any()
    }

    private val appContext = context.applicationContext
    private val preferences = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private val keyPair by lazy { synchronized(identityLock) { loadOrCreateKeyPair() } }

    val deviceId: String
        get() = synchronized(identityLock) {
            preferences.getString(DEVICE_ID_KEY, null) ?: UUID.randomUUID().toString().also {
                check(preferences.edit().putString(DEVICE_ID_KEY, it).commit()) {
                    "Could not persist this device identity"
                }
            }
        }

    val publicKeyEncoded: ByteArray
        get() = keyPair.public.encoded

    fun sign(payload: ByteArray): ByteArray {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(keyPair.private)
        signer.update(payload)
        return signer.sign()
    }

    fun verify(publicKeyBytes: ByteArray, payload: ByteArray, signatureBytes: ByteArray) {
        val publicKey = KeyFactory.getInstance("EC")
            .generatePublic(X509EncodedKeySpec(publicKeyBytes))
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(publicKey)
        verifier.update(payload)
        require(verifier.verify(signatureBytes)) {
            "Nearby device identity signature is invalid"
        }
    }

    /** Returns true for a newly trusted key; rejects key changes for known IDs. */
    fun trustRemote(deviceId: String, publicKeyBytes: ByteArray): Boolean = synchronized(identityLock) {
        UUID.fromString(deviceId)
        val key = "trusted_device_$deviceId"
        val encoded = Base64.encodeToString(publicKeyBytes, Base64.NO_WRAP)
        val existing = preferences.getString(key, null)
        if (existing != null) {
            val oldBytes = Base64.decode(existing, Base64.NO_WRAP)
            require(MessageDigest.isEqual(oldBytes, publicKeyBytes)) {
                "The identity key for this device has changed. Connection blocked."
            }
            false
        } else {
            check(preferences.edit().putString(key, encoded).commit()) {
                "Could not save the nearby device's trusted identity"
            }
            true
        }
    }

    fun fingerprint(publicKeyBytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(publicKeyBytes)
            .joinToString("") { "%02X".format(it) }
            .chunked(4).joinToString(":")

    private fun loadOrCreateKeyPair(): java.security.KeyPair {
        keyStore.load(null)
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            val generator = KeyPairGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_EC,
                "AndroidKeyStore"
            )
            generator.initialize(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
                )
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(false)
                    .build()
            )
            generator.generateKeyPair()
            keyStore.load(null)
        }
        val certificate = keyStore.getCertificate(KEY_ALIAS)
            ?: error("Android Keystore identity certificate is unavailable")
        val privateKey = keyStore.getKey(KEY_ALIAS, null) as? java.security.PrivateKey
            ?: error("Android Keystore identity private key is unavailable")
        return java.security.KeyPair(certificate.publicKey, privateKey)
    }
}
