package com.example.blitzshare

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pDeviceList
import android.net.wifi.p2p.WifiP2pInfo
import android.net.wifi.p2p.WifiP2pManager
import android.net.wifi.WpsInfo
import android.provider.Settings
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.io.File
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import java.util.UUID

class MainActivity : FlutterActivity() {
    companion object {
        private const val METHOD_CHANNEL = "com.blitzshare/native_discovery"
        private const val EVENT_CHANNEL = "com.blitzshare/native_discovery/events"
        private val SERVICE_UUID: UUID = UUID.fromString("b17a5a11-2b51-4a55-9f44-6c69747a7368")
        private const val PEER_TIMEOUT_MS = 10_000L
        private const val APP_SESSION_PORT = 42621
        private const val APP_PROTOCOL = "blitzshare/1"
    }

    private val handler = Handler(Looper.getMainLooper())
    private var eventSink: EventChannel.EventSink? = null
    private var scanner: BluetoothLeScanner? = null
    private var advertiser: BluetoothLeAdvertiser? = null
    private var scanCallback: ScanCallback? = null
    private var advertiseCallback: AdvertiseCallback? = null
    private val lastSeen = mutableMapOf<String, Long>()
    private var expiryTask: Runnable? = null
    private var wifiP2pManager: WifiP2pManager? = null
    private var wifiP2pChannel: WifiP2pManager.Channel? = null
    private var wifiP2pReceiver: BroadcastReceiver? = null
    private var wifiReceiverRegistered = false
    private val socketExecutor = Executors.newCachedThreadPool()
    @Volatile private var appSessionStarting = false
    @Volatile private var appSocket: Socket? = null
    @Volatile private var secureChannel: SecureRecordChannel? = null
    @Volatile private var appServerSocket: ServerSocket? = null
    @Volatile private var sendActive = false
    @Volatile private var receiveActive = false
    private data class PendingApproval(val latch: CountDownLatch, @Volatile var accepted: Boolean = false)
    private val pendingApprovals = java.util.concurrent.ConcurrentHashMap<String, PendingApproval>()

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, EVENT_CHANNEL)
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    eventSink = events
                }

                override fun onCancel(arguments: Any?) {
                    eventSink = null
                }
            })

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, METHOD_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "getAndroidSdk" -> result.success(Build.VERSION.SDK_INT)
                    "sendFile" -> {
                        val filePath = call.argument<String>("path")
                        if (filePath.isNullOrBlank()) result.error("INVALID_FILE", "A file path is required", null)
                        else sendFile(filePath, result)
                    }
                    "startReceiving" -> startReceiving(result)
                    "disconnectPeer" -> disconnectPeer(result)
                    "respondIncomingTransfer" -> {
                        val id = call.argument<String>("transferId")
                        val accepted = call.argument<Boolean>("accepted") ?: false
                        val pending = id?.let { pendingApprovals[it] }
                        if (pending == null) result.error("UNKNOWN_TRANSFER", "This incoming request is no longer active", null)
                        else { pending.accepted = accepted; pending.latch.countDown(); result.success(true) }
                    }
                    "startDiscovery" -> startDiscovery(result)
                    "startWifiDirectDiscovery" -> startWifiDirectDiscovery(result)
                    "connectWifiDirectPeer" -> {
                        val address = call.argument<String>("deviceAddress")
                        if (address.isNullOrBlank()) result.error("INVALID_DEVICE", "A Wi-Fi Direct device address is required", null)
                        else connectWifiDirectPeer(address, result)
                    }
                    "stopWifiDirectDiscovery" -> {
                        stopWifiDirectDiscovery()
                        result.success("Wi-Fi Direct discovery stopped")
                    }
                    "stopDiscovery" -> {
                        stopDiscovery()
                        result.success("Discovery stopped")
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun startDiscovery(result: MethodChannel.Result) {
        val manager = getSystemService(BLUETOOTH_SERVICE) as BluetoothManager
        val adapter = manager.adapter
        if (adapter == null || !adapter.isEnabled) {
            result.error("BLUETOOTH_UNAVAILABLE", "Bluetooth is unavailable or turned off", null)
            return
        }
        val bleScanner = adapter.bluetoothLeScanner
        val bleAdvertiser = adapter.bluetoothLeAdvertiser
        if (bleScanner == null || bleAdvertiser == null) {
            result.error("BLE_UNSUPPORTED", "This device does not support BLE scanning and advertising", null)
            return
        }

        stopDiscovery()
        scanner = bleScanner
        advertiser = bleAdvertiser

        val filter = ScanFilter.Builder()
            .setServiceUuid(ParcelUuid(SERVICE_UUID))
            .build()
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .build()

        val scanListener = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, scanResult: ScanResult) {
                publishPeer(scanResult)
            }

            override fun onBatchScanResults(results: MutableList<ScanResult>) {
                results.forEach(::publishPeer)
            }

            override fun onScanFailed(errorCode: Int) {
                publishStatus("BLE scan failed (code $errorCode)")
            }
        }

        scanCallback = scanListener
        try {
            bleScanner.startScan(listOf(filter), settings, scanListener)
        } catch (security: SecurityException) {
            result.error("BLUETOOTH_PERMISSION", "Bluetooth scan permission is missing", null)
            return
        } catch (error: Exception) {
            result.error("SCAN_START_FAILED", error.message, null)
            return
        }

        val advertiseSettings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_LOW)
            .setConnectable(false)
            .build()
        val advertiseData = AdvertiseData.Builder()
            .addServiceUuid(ParcelUuid(SERVICE_UUID))
            .build()
        val scanResponse = AdvertiseData.Builder()
            .setIncludeDeviceName(true)
            .build()

        val advertiseListener = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
                publishStatus("Discovering nearby BlitzShare devices")
            }

            override fun onStartFailure(errorCode: Int) {
                publishStatus("BLE advertising failed (code $errorCode)")
            }
        }

        advertiseCallback = advertiseListener
        try {
            bleAdvertiser.startAdvertising(
                advertiseSettings,
                advertiseData,
                scanResponse,
                advertiseListener
            )
        } catch (security: SecurityException) {
            bleScanner.stopScan(scanCallback)
            result.error("BLUETOOTH_PERMISSION", "Bluetooth advertise permission is missing", null)
            return
        } catch (error: Exception) {
            bleScanner.stopScan(scanCallback)
            result.error("ADVERTISE_START_FAILED", error.message, null)
            return
        }

        scheduleExpiry()
        result.success("Discovering nearby BlitzShare devices")
    }


    private fun ensureDiscoveryForegroundService() {
        val intent = Intent(this, DiscoveryForegroundService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
            else startService(intent)
        } catch (error: Exception) {
            publishStatus("Background discovery service could not start: ${error.message ?: "unknown error"}")
        }
    }

    private fun stopDiscoveryForegroundService() {
        runCatching { stopService(Intent(this, DiscoveryForegroundService::class.java)) }
    }

    private fun startWifiDirectDiscovery(result: MethodChannel.Result) {
        val manager = getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
        if (manager == null) {
            result.error("WIFI_P2P_UNAVAILABLE", "Wi-Fi Direct is not available on this device", null)
            return
        }
        ensureDiscoveryForegroundService()
        val channel = manager.initialize(this, mainLooper) {
            publishStatus("Wi-Fi Direct channel disconnected; restart discovery")
        }
        wifiP2pManager = manager
        wifiP2pChannel = channel
        if (!wifiReceiverRegistered) {
            val filter = IntentFilter().apply {
                addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION)
            }
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    when (intent.action) {
                        WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION -> {
                            val state = intent.getIntExtra(WifiP2pManager.EXTRA_WIFI_STATE, -1)
                            publishStatus(if (state == WifiP2pManager.WIFI_P2P_STATE_ENABLED) "Wi-Fi Direct is enabled" else "Wi-Fi Direct is disabled")
                        }
                        WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION -> requestWifiPeers()
                        WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION -> requestWifiConnectionInfo()
                        WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION -> {
                            val device = if (Build.VERSION.SDK_INT >= 33) {
                                intent.getParcelableExtra(WifiP2pManager.EXTRA_WIFI_P2P_DEVICE, WifiP2pDevice::class.java)
                            } else {
                                @Suppress("DEPRECATION")
                                intent.getParcelableExtra(WifiP2pManager.EXTRA_WIFI_P2P_DEVICE)
                            }
                            device?.let { publishWifiEvent(mapOf("type" to "wifiThisDevice", "name" to it.deviceName, "status" to it.status)) }
                        }
                    }
                }
            }
            wifiP2pReceiver = receiver
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(receiver, filter)
            }
            wifiReceiverRegistered = true
        }
        try {
            manager.discoverPeers(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    publishStatus("Scanning for nearby Wi-Fi Direct devices")
                    result.success("Wi-Fi Direct peer discovery started")
                }
                override fun onFailure(reason: Int) {
                    result.error("WIFI_P2P_DISCOVERY_FAILED", wifiP2pFailure(reason), null)
                }
            })
        } catch (security: SecurityException) {
            result.error("WIFI_P2P_PERMISSION", "Nearby Wi-Fi permission is missing", null)
        } catch (error: Exception) {
            result.error("WIFI_P2P_START_FAILED", error.message, null)
        }
    }

    private fun requestWifiPeers() {
        val manager = wifiP2pManager ?: return
        val channel = wifiP2pChannel ?: return
        try {
            manager.requestPeers(channel) { peers: WifiP2pDeviceList ->
                peers.deviceList.forEach { device ->
                    publishWifiEvent(mapOf("type" to "wifiPeer", "peer" to mapOf(
                        "id" to device.deviceAddress,
                        "name" to device.deviceName.ifBlank { "Wi-Fi Direct device" },
                        "status" to device.status,
                        "statusLabel" to wifiDeviceStatus(device.status),
                        "protocol" to "wifi_direct"
                    )))
                }
            }
        } catch (security: SecurityException) {
            publishStatus("Wi-Fi Direct permission is missing")
        }
    }

    private fun connectWifiDirectPeer(address: String, result: MethodChannel.Result) {
        val manager = wifiP2pManager
        val channel = wifiP2pChannel
        if (manager == null || channel == null) {
            result.error("WIFI_P2P_NOT_STARTED", "Start Wi-Fi Direct discovery first", null)
            return
        }
        val config = WifiP2pConfig().apply {
            deviceAddress = address
            wps.setup = WpsInfo.PBC
        }
        try {
            manager.connect(channel, config, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    publishWifiEvent(mapOf("type" to "wifiConnecting", "deviceAddress" to address))
                    result.success("Wi-Fi Direct connection negotiation started")
                }
                override fun onFailure(reason: Int) {
                    result.error("WIFI_P2P_CONNECT_FAILED", wifiP2pFailure(reason), null)
                }
            })
        } catch (security: SecurityException) {
            result.error("WIFI_P2P_PERMISSION", "Nearby Wi-Fi permission is missing", null)
        }
    }

    private fun requestWifiConnectionInfo() {
        val manager = wifiP2pManager ?: return
        val channel = wifiP2pChannel ?: return
        try {
            manager.requestConnectionInfo(channel) { info: WifiP2pInfo ->
                if (info.groupFormed) {
                    publishWifiEvent(mapOf("type" to "wifiConnected", "isGroupOwner" to info.isGroupOwner,
                        "groupOwnerAddress" to info.groupOwnerAddress?.hostAddress))
                    startAppSession(info.isGroupOwner, info.groupOwnerAddress?.hostAddress)
                } else {
                    closeAppSession()
                    publishWifiEvent(mapOf("type" to "wifiDisconnected"))
                }
            }
        } catch (security: SecurityException) {
            publishStatus("Unable to read Wi-Fi Direct connection state: permission missing")
        }
    }


    private fun localDeviceName(): String {
        val configured = runCatching {
            Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)
        }.getOrNull()
        return configured?.takeIf { it.isNotBlank() }
            ?: listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }.joinToString(" ")
    }

    private fun startAppSession(isGroupOwner: Boolean, groupOwnerAddress: String?) {
        synchronized(this) {
            if (appSessionStarting || (appSocket?.let { it.isConnected && !it.isClosed } == true)) return
            appSessionStarting = true
        }
        socketExecutor.execute {
            var candidate: Socket? = null
            var server: ServerSocket? = null
            try {
                candidate = if (isGroupOwner) {
                    server = ServerSocket()
                    appServerSocket = server
                    server.reuseAddress = true
                    server.bind(InetSocketAddress(APP_SESSION_PORT))
                    server.soTimeout = 30_000
                    publishWifiEvent(mapOf("type" to "appSessionWaiting"))
                    server.accept().also {
                        runCatching { server?.close() }
                        appServerSocket = null
                    }
                } else {
                    val host = groupOwnerAddress
                        ?: throw IllegalStateException("Wi-Fi Direct group owner address is unavailable")
                    Socket().also {
                        it.connect(InetSocketAddress(host, APP_SESSION_PORT), 20_000)
                        it.soTimeout = 30_000
                    }
                }
                candidate.soTimeout = 30_000
                val channel = SecureRecordChannel.establish(candidate, isGroupOwner)
                candidate.soTimeout = 0
                val localHello = JSONObject().apply {
                    put("type", "secure_session")
                    put("protocol", APP_PROTOCOL)
                    put("deviceName", localDeviceName())
                    put("nonce", UUID.randomUUID().toString())
                }
                channel.sendRecord(localHello.toString().toByteArray(StandardCharsets.UTF_8))
                val remoteHello = JSONObject(String(channel.receiveRecord(), StandardCharsets.UTF_8))
                validateSecureHello(remoteHello)
                secureChannel = channel
                appSocket = candidate
                publishWifiEvent(mapOf(
                    "type" to "appSessionReady",
                    "peerName" to remoteHello.optString("deviceName", "BlitzShare device"),
                    "protocol" to APP_PROTOCOL,
                    "encrypted" to true,
                    "identityVerified" to false
                ))
                candidate = null
            } catch (error: Exception) {
                runCatching { candidate?.close() }
                publishWifiEvent(mapOf("type" to "appSessionFailed",
                    "message" to (error.message ?: "Secure session setup failed")))
            } finally {
                runCatching { server?.close() }
                appServerSocket = null
                synchronized(this) { appSessionStarting = false }
            }
        }
    }

    private fun disconnectPeer(result: MethodChannel.Result) {
        closeAppSession()
        val manager = wifiP2pManager
        val channel = wifiP2pChannel
        if (manager == null || channel == null) {
            publishWifiEvent(mapOf("type" to "wifiDisconnected"))
            result.success("Disconnected")
            return
        }
        try {
            manager.removeGroup(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    publishWifiEvent(mapOf("type" to "wifiDisconnected"))
                    result.success("Disconnected from nearby device")
                }
                override fun onFailure(reason: Int) {
                    publishWifiEvent(mapOf("type" to "wifiDisconnected"))
                    result.error("WIFI_P2P_DISCONNECT_FAILED", wifiP2pFailure(reason), null)
                }
            })
        } catch (security: SecurityException) {
            result.error("WIFI_P2P_PERMISSION", "Nearby Wi-Fi permission is missing", null)
        }
    }

    private fun sendFile(filePath: String, result: MethodChannel.Result) {
        val channel = secureChannel
        if (channel == null || appSocket?.isClosed != false) {
            result.error("SESSION_NOT_READY", "Connect to a BlitzShare device first", null)
            return
        }
        if (sendActive || receiveActive) {
            result.error("TRANSFER_BUSY", "Finish the current transfer mode first", null)
            return
        }
        val source = File(filePath)
        if (!source.isFile || !source.canRead()) {
            result.error("FILE_UNAVAILABLE", "The selected file cannot be read", null)
            return
        }
        sendActive = true
        socketExecutor.execute {
            val socket = appSocket
            val previousTimeout = socket?.soTimeout ?: 0
            try {
                // Give the receiver time to enter receive mode and approve the offer.
                socket?.soTimeout = TimeUnit.MINUTES.toMillis(6).toInt()
                TransferStream.sendFile(channel, source) { progress ->
                    publishWifiEvent(mapOf("type" to "fileSendProgress",
                        "transferId" to progress.transferId,
                        "transferredBytes" to progress.transferredBytes,
                        "totalBytes" to progress.totalBytes))
                }
                publishWifiEvent(mapOf("type" to "fileSendComplete", "fileName" to source.name))
                handler.post { result.success("File sent and verified by the receiver") }
            } catch (error: Exception) {
                publishWifiEvent(mapOf("type" to "fileTransferError", "message" to (error.message ?: "File send failed")))
                handler.post { result.error("FILE_SEND_FAILED", error.message, null) }
            } finally {
                runCatching { socket?.soTimeout = previousTimeout }
                sendActive = false
            }
        }
    }

    private fun startReceiving(result: MethodChannel.Result) {
        val channel = secureChannel
        if (channel == null || appSocket?.isClosed != false) {
            result.error("SESSION_NOT_READY", "Connect to a BlitzShare device first", null)
            return
        }
        if (receiveActive || sendActive) {
            result.error("TRANSFER_BUSY", "A transfer is already active", null)
            return
        }
        receiveActive = true
        result.success("Waiting for an incoming file offer")
        socketExecutor.execute {
            try {
                val partialDirectory = File(getExternalFilesDir(null) ?: cacheDir, "transfer-parts")
                while (secureChannel === channel && appSocket?.isClosed == false) {
                    val location = TransferStream.receiveFile(
                        channel = channel,
                        partialDirectory = partialDirectory,
                        onOffer = { offer ->
                            val decision = PendingApproval(CountDownLatch(1))
                            pendingApprovals[offer.transferId] = decision
                            publishWifiEvent(mapOf("type" to "incomingFileOffer",
                                "transferId" to offer.transferId,
                                "fileName" to offer.fileName,
                                "fileSize" to offer.fileSize))
                            try {
                                decision.latch.await(5, TimeUnit.MINUTES) && decision.accepted
                            } catch (_: Exception) {
                                false
                            } finally {
                                pendingApprovals.remove(offer.transferId)
                            }
                        },
                        publishFile = { file, name -> AndroidDownloads.publish(this, file, name) },
                        onProgress = { progress ->
                            publishWifiEvent(mapOf("type" to "fileReceiveProgress",
                                "transferId" to progress.transferId,
                                "transferredBytes" to progress.transferredBytes,
                                "totalBytes" to progress.totalBytes))
                        }
                    )
                    if (location != null) {
                        publishWifiEvent(mapOf("type" to "fileReceived", "location" to location))
                    }
                }
            } catch (error: Exception) {
                if (secureChannel === channel) {
                    publishWifiEvent(mapOf("type" to "fileTransferError",
                        "message" to (error.message ?: "Receive session ended")))
                }
            } finally {
                pendingApprovals.values.forEach { it.accepted = false; it.latch.countDown() }
                pendingApprovals.clear()
                receiveActive = false
                publishWifiEvent(mapOf("type" to "receiveLoopStopped"))
            }
        }
    }

    private fun validateSecureHello(message: JSONObject) {
        if (message.optString("type") != "secure_session" ||
            message.optString("protocol") != APP_PROTOCOL ||
            message.optString("nonce").isBlank() ||
            message.optString("deviceName").isBlank()) {
            throw IllegalStateException("The nearby device sent an invalid BlitzShare session hello")
        }
    }

    private fun closeAppSession() {
        runCatching { secureChannel?.close() }
        runCatching { appSocket?.close() }
        runCatching { appServerSocket?.close() }
        pendingApprovals.values.forEach { it.accepted = false; it.latch.countDown() }
        pendingApprovals.clear()
        sendActive = false
        receiveActive = false
        secureChannel = null
        appSocket = null
        appServerSocket = null
        synchronized(this) { appSessionStarting = false }
    }

    private fun publishWifiEvent(event: Map<String, Any?>) {
        handler.post { eventSink?.success(event) }
    }

    private fun wifiP2pFailure(reason: Int): String = when (reason) {
        WifiP2pManager.BUSY -> "Wi-Fi Direct is busy; try again shortly"
        WifiP2pManager.ERROR -> "Wi-Fi Direct encountered an internal error"
        WifiP2pManager.P2P_UNSUPPORTED -> "Wi-Fi Direct is not supported by this device"
        else -> "Wi-Fi Direct operation failed (code $reason)"
    }

    private fun wifiDeviceStatus(status: Int): String = when (status) {
        WifiP2pDevice.AVAILABLE -> "Available"
        WifiP2pDevice.INVITED -> "Invited"
        WifiP2pDevice.CONNECTED -> "Connected"
        WifiP2pDevice.FAILED -> "Failed"
        WifiP2pDevice.UNAVAILABLE -> "Unavailable"
        else -> "Unknown"
    }

    private fun stopWifiDirectDiscovery() {
        val manager = wifiP2pManager
        val channel = wifiP2pChannel
        if (manager != null && channel != null) {
            runCatching {
                manager.stopPeerDiscovery(channel, object : WifiP2pManager.ActionListener {
                    override fun onSuccess() {}
                    override fun onFailure(reason: Int) {}
                })
            }
        }
        if (wifiReceiverRegistered) {
            wifiP2pReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
            wifiReceiverRegistered = false
        }
        wifiP2pReceiver = null
        wifiP2pManager = null
        wifiP2pChannel = null
        stopDiscoveryForegroundService()
    }

    private fun publishPeer(result: ScanResult) {
        val device = result.device
        val id = device.address
        val name = result.scanRecord?.deviceName
            ?: runCatching { device.name }.getOrNull()
            ?: "Android device"
        val now = System.currentTimeMillis()
        lastSeen[id] = now
        handler.post {
            eventSink?.success(
                mapOf(
                    "type" to "peer",
                    "peer" to mapOf(
                        "id" to id,
                        "name" to name,
                        "rssi" to result.rssi
                    )
                )
            )
        }
    }

    private fun scheduleExpiry() {
        val task = object : Runnable {
            override fun run() {
                val cutoff = System.currentTimeMillis() - PEER_TIMEOUT_MS
                val expired = lastSeen.filterValues { it < cutoff }.keys.toList()
                expired.forEach { id ->
                    lastSeen.remove(id)
                    eventSink?.success(mapOf("type" to "expired", "id" to id))
                }
                handler.postDelayed(this, 2_000L)
            }
        }
        expiryTask = task
        handler.postDelayed(task, 2_000L)
    }

    private fun publishStatus(message: String) {
        handler.post {
            eventSink?.success(mapOf("type" to "status", "message" to message))
        }
    }

    private fun stopDiscovery() {
        expiryTask?.let(handler::removeCallbacks)
        expiryTask = null
        scanCallback?.let { callback ->
            runCatching { scanner?.stopScan(callback) }
        }
        advertiseCallback?.let { callback ->
            runCatching { advertiser?.stopAdvertising(callback) }
        }
        scanCallback = null
        advertiseCallback = null
        scanner = null
        advertiser = null
        lastSeen.clear()
    }

    override fun onDestroy() {
        stopDiscovery()
        stopWifiDirectDiscovery()
        closeAppSession()
        socketExecutor.shutdownNow()
        super.onDestroy()
    }
}
