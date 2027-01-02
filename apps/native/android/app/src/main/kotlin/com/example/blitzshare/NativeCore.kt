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
}
