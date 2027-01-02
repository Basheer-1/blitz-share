package com.example.blitzshare

/** JNI entry point for the portable Rust transport-policy core. */
internal object NativeCore {
    private val libraryLoaded: Boolean

    init {
        libraryLoaded = runCatching {
            System.loadLibrary("blitzshare_native_core")
            true
        }.getOrDefault(false)
    }

    fun version(): String {
        check(libraryLoaded) {
            "BlitzShare Rust core is not packaged for this Android ABI"
        }
        return nativeVersion()
    }

    fun queueTransfer(requestId: String, peerId: String, fileName: String, fileSize: Long): Boolean {
        check(libraryLoaded) { "BlitzShare Rust core is not packaged for this Android ABI" }
        return nativeQueueTransfer(requestId, peerId, fileName, fileSize)
    }

    fun startNextTransfer(): String {
        check(libraryLoaded) { "BlitzShare Rust core is not packaged for this Android ABI" }
        return nativeStartNextTransfer()
    }

    fun markTransferTransferring(requestId: String): Boolean {
        check(libraryLoaded) { "BlitzShare Rust core is not packaged for this Android ABI" }
        return nativeMarkTransferTransferring(requestId)
    }

    fun finishTransfer(requestId: String, success: Boolean): Boolean {
        check(libraryLoaded) { "BlitzShare Rust core is not packaged for this Android ABI" }
        return nativeFinishTransfer(requestId, success)
    }

    fun clearPendingTransfers(): Int {
        check(libraryLoaded) { "BlitzShare Rust core is not packaged for this Android ABI" }
        return nativeClearPendingTransfers()
    }

    fun negotiateTransport(
        localWifiDirect: Boolean,
        localWifiAware: Boolean,
        remoteWifiDirect: Boolean,
        remoteWifiAware: Boolean
    ): String {
        check(libraryLoaded) {
            "BlitzShare Rust core is not packaged for this Android ABI"
        }
        return nativeNegotiateTransport(
            localWifiDirect,
            localWifiAware,
            remoteWifiDirect,
            remoteWifiAware
        )
    }

    private external fun nativeVersion(): String
    private external fun nativeNegotiateTransport(
        localWifiDirect: Boolean,
        localWifiAware: Boolean,
        remoteWifiDirect: Boolean,
        remoteWifiAware: Boolean
    ): String
    private external fun nativeQueueTransfer(
        requestId: String,
        peerId: String,
        fileName: String,
        fileSize: Long
    ): Boolean
    private external fun nativeStartNextTransfer(): String
    private external fun nativeMarkTransferTransferring(requestId: String): Boolean
    private external fun nativeFinishTransfer(requestId: String, success: Boolean): Boolean
    private external fun nativeClearPendingTransfers(): Int
}
