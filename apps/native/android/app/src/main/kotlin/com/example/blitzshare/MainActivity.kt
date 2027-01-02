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
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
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
        private const val APP_PROTOCOL = "blitzshare/2"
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
    private var serviceEventReceiver: BroadcastReceiver? = null
    private val socketExecutor = Executors.newFixedThreadPool(8)
    @Volatile private var appSessionStarting = false
    @Volatile private var appServerSocket: ServerSocket? = null
    @Volatile private var sendActive = false
    private data class PeerSession(
        val deviceId: String,
        val deviceName: String,
        val socket: Socket,
        val channel: SecureRecordChannel,
        val fingerprint: String,
        val firstContact: Boolean
    )
    private val peerSessions = java.util.concurrent.ConcurrentHashMap<String, PeerSession>()
    private val receivingPeers = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private data class PendingApproval(val peerDeviceId: String, val latch: CountDownLatch, @Volatile var accepted: Boolean = false)
    private val pendingApprovals = java.util.concurrent.ConcurrentHashMap<String, PendingApproval>()

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, EVENT_CHANNEL)
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    eventSink = events
                    startDiscoveryService(DiscoveryForegroundService.ACTION_SNAPSHOT)
                }

                override fun onCancel(arguments: Any?) {
                    eventSink = null
                }
            })

        registerDiscoveryServiceEvents()

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, METHOD_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "getAndroidSdk" -> result.success(Build.VERSION.SDK_INT)
                    "sendFile" -> {
                        val filePath = call.argument<String>("path")
                        val peerId = call.argument<String>("peerId") ?: peerSessions.keys.firstOrNull()
                        if (filePath.isNullOrBlank()) result.error("INVALID_FILE", "A file path is required", null)
                        else if (peerId.isNullOrBlank()) result.error("SESSION_NOT_READY", "Connect to a BlitzShare device first", null)
                        else sendFiles(listOf(filePath), peerId, result)
                    }
                    "sendFiles" -> {
                        val paths = call.argument<List<String>>("paths")
                        val peerId = call.argument<String>("peerId") ?: peerSessions.keys.firstOrNull()
                        if (paths.isNullOrEmpty()) result.error("INVALID_FILES", "At least one file is required", null)
                        else if (peerId.isNullOrBlank()) result.error("SESSION_NOT_READY", "Connect to a BlitzShare device first", null)
                        else sendFiles(paths, peerId, result)
                    }
                    "startReceiving" -> {
                        val peerId = call.argument<String>("peerId") ?: peerSessions.keys.firstOrNull()
                        if (peerId.isNullOrBlank()) result.error("SESSION_NOT_READY", "Connect to a BlitzShare device first", null)
                        else startReceiving(peerId, result)
                    }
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

    private fun registerDiscoveryServiceEvents() {
        if (serviceEventReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val type = intent.getStringExtra(DiscoveryForegroundService.EXTRA_EVENT_TYPE) ?: return
                val fields = mutableMapOf<String, Any?>()
                intent.extras?.keySet()?.forEach { key ->
                    if (key != DiscoveryForegroundService.EXTRA_EVENT_TYPE) {
                        fields[key] = intent.extras?.get(key)
                    }
                }
                when (type) {
                    "peer" -> handler.post {
                        eventSink?.success(mapOf("type" to "peer", "peer" to fields))
                    }
                    "wifiPeer" -> handler.post {
                        eventSink?.success(mapOf("type" to "wifiPeer", "peer" to fields))
                    }
                    else -> handler.post {
                        eventSink?.success(mapOf("type" to type) + fields)
                    }
                }
            }
        }
        serviceEventReceiver = receiver
        val filter = IntentFilter(DiscoveryForegroundService.ACTION_EVENT)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(receiver, filter)
        }
    }

    private fun startDiscoveryService(action: String) {
        val intent = Intent(this, DiscoveryForegroundService::class.java).setAction(action)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
            else startService(intent)
        } catch (error: Exception) {
            publishStatus("Nearby discovery service could not start: ${error.message ?: "unknown error"}")
        }
    }

    private fun startDiscovery(result: MethodChannel.Result) {
        startDiscoveryService(DiscoveryForegroundService.ACTION_START_BLE)
        result.success("Balanced BLE discovery requested")
    }

    private fun startWifiDirectDiscovery(result: MethodChannel.Result) {
        val manager = getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
        if (manager == null) {
            result.error("WIFI_P2P_UNAVAILABLE", "Wi-Fi Direct is not available on this device", null)
            return
        }
        val channel = manager.initialize(this, mainLooper) {
            publishStatus("Wi-Fi Direct connection channel disconnected; restart discovery")
        }
        wifiP2pManager = manager
        wifiP2pChannel = channel
        if (!wifiReceiverRegistered) {
            val filter = IntentFilter().apply {
                addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION)
            }
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    when (intent.action) {
                        WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION -> {
                            val state = intent.getIntExtra(WifiP2pManager.EXTRA_WIFI_STATE, -1)
                            publishStatus(
                                if (state == WifiP2pManager.WIFI_P2P_STATE_ENABLED)
                                    "Wi-Fi Direct is enabled"
                                else "Wi-Fi Direct is disabled"
                            )
                        }
                        WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION ->
                            requestWifiConnectionInfo()
                        WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION -> {
                            val device = if (Build.VERSION.SDK_INT >= 33) {
                                intent.getParcelableExtra(
                                    WifiP2pManager.EXTRA_WIFI_P2P_DEVICE,
                                    WifiP2pDevice::class.java
                                )
                            } else {
                                @Suppress("DEPRECATION")
                                intent.getParcelableExtra(WifiP2pManager.EXTRA_WIFI_P2P_DEVICE)
                            }
                            device?.let {
                                publishWifiEvent(mapOf(
                                    "type" to "wifiThisDevice",
                                    "name" to it.deviceName,
                                    "status" to it.status
                                ))
                            }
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
        startDiscoveryService(DiscoveryForegroundService.ACTION_START_P2P)
        requestWifiConnectionInfo()
        result.success("Balanced Wi-Fi Direct discovery requested")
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
            // Prefer the selected peer as group owner so it can accept other
            // nearby clients in the same Wi-Fi Direct group.
            groupOwnerIntent = 0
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
            val serverAlreadyListening = appServerSocket?.let { it.isBound && !it.isClosed } == true
            if (appSessionStarting || (isGroupOwner && serverAlreadyListening)) return
            if (!isGroupOwner && peerSessions.isNotEmpty()) return
            appSessionStarting = true
        }
        socketExecutor.execute {
            var server: ServerSocket? = null
            var candidate: Socket? = null
            try {
                if (isGroupOwner) {
                    val localGroupAddress = groupOwnerAddress
                        ?: throw IllegalStateException("Wi-Fi Direct group owner address is unavailable")
                    server = bindGroupOwnerListener(localGroupAddress)
                    appServerSocket = server
                    publishWifiEvent(mapOf("type" to "appSessionWaiting"))
                    while (!server.isClosed) {
                        val accepted = server.accept()
                        socketExecutor.execute { establishPeerSession(accepted, true) }
                    }
                } else {
                    val host = groupOwnerAddress
                        ?: throw IllegalStateException("Wi-Fi Direct group owner address is unavailable")
                    candidate = connectToGroupOwner(host)
                    establishPeerSession(candidate, false)
                    candidate = null
                }
            } catch (error: Exception) {
                if (server?.isClosed != true) {
                    publishWifiEvent(mapOf(
                        "type" to "appSessionFailed",
                        "message" to (error.message ?: "Secure session setup failed")
                    ))
                }
                runCatching { candidate?.close() }
            } finally {
                runCatching { server?.close() }
                if (appServerSocket === server) appServerSocket = null
                synchronized(this) { appSessionStarting = false }
            }
        }
    }

    private fun bindGroupOwnerListener(groupOwnerAddress: String): ServerSocket {
        var lastError: Exception? = null
        repeat(8) { attempt ->
            val server = ServerSocket()
            try {
                server.reuseAddress = true
                // Bind only to the Wi-Fi Direct group interface, not every
                // network interface on the Android device.
                server.bind(InetSocketAddress(groupOwnerAddress, APP_SESSION_PORT))
                return server
            } catch (error: Exception) {
                lastError = error
                runCatching { server.close() }
                if (attempt < 7) Thread.sleep(400L * (attempt + 1))
            }
        }
        throw IllegalStateException(
            "Could not bind the BlitzShare listener to the Wi-Fi Direct group interface",
            lastError
        )
    }

    private fun connectToGroupOwner(host: String): Socket {
        var lastError: Exception? = null
        repeat(8) { attempt ->
            val socket = Socket()
            try {
                socket.connect(InetSocketAddress(host, APP_SESSION_PORT), 3_000)
                socket.soTimeout = 30_000
                return socket
            } catch (error: Exception) {
                lastError = error
                runCatching { socket.close() }
                if (attempt < 7) Thread.sleep(400L * (attempt + 1))
            }
        }
        throw IllegalStateException(
            "Could not reach the BlitzShare listener on the Wi-Fi Direct group owner",
            lastError
        )
    }

    private fun establishPeerSession(socket: Socket, isServer: Boolean) {
        try {
            socket.soTimeout = 30_000
            val established = SecureRecordChannel.establish(
                socket,
                isServer,
                DeviceIdentityStore(applicationContext),
                localDeviceName()
            )
            socket.soTimeout = 0
            val coreVersion = NativeCore.version()
            val session = PeerSession(
                deviceId = established.peerDeviceId,
                deviceName = established.peerDeviceName,
                socket = socket,
                channel = established.channel,
                fingerprint = established.peerFingerprint,
                firstContact = established.firstContact
            )
            peerSessions.put(established.peerDeviceId, session)?.let { previous ->
                runCatching { previous.channel.close() }
                runCatching { previous.socket.close() }
            }
            publishWifiEvent(mapOf(
                "type" to "appSessionReady",
                "peerName" to established.peerDeviceName,
                "peerDeviceId" to established.peerDeviceId,
                "peerFingerprint" to established.peerFingerprint,
                "protocol" to APP_PROTOCOL,
                "encrypted" to true,
                "identityVerified" to true,
                "firstContact" to established.firstContact,
                "selectedTransport" to established.selectedTransport,
                "nativeCoreVersion" to coreVersion,
                "connectedPeerCount" to peerSessions.size
            ))
        } catch (error: Exception) {
            runCatching { socket.close() }
            publishWifiEvent(mapOf(
                "type" to "appSessionFailed",
                "message" to (error.message ?: "Secure session setup failed")
            ))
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

    private fun sendFiles(filePaths: List<String>, peerDeviceId: String, result: MethodChannel.Result) {
        val session = peerSessions[peerDeviceId]
        if (session == null || session.socket.isClosed) {
            result.error("SESSION_NOT_READY", "The selected nearby device is no longer connected", null)
            return
        }
        if (sendActive || receivingPeers.isNotEmpty()) {
            result.error("TRANSFER_BUSY", "Finish the active transfer before starting another", null)
            return
        }
        val sources = filePaths.distinct().map(::File)
        val invalid = sources.firstOrNull { !it.isFile || !it.canRead() }
        if (invalid != null) {
            result.error("FILE_UNAVAILABLE", "The selected file cannot be read: ${invalid.name}", null)
            return
        }

        val jobs = linkedMapOf<String, File>()
        for (source in sources) {
            val requestId = UUID.randomUUID().toString()
            val queued = try {
                NativeCore.queueTransfer(requestId, peerDeviceId, source.name, source.length())
            } catch (error: Exception) {
                runCatching { NativeCore.clearPendingTransfers() }
                result.error("RUST_CORE_UNAVAILABLE", error.message, null)
                return
            }
            if (!queued) {
                runCatching { NativeCore.clearPendingTransfers() }
                result.error("TRANSFER_QUEUE_FAILED", "Rust transfer scheduler rejected ${source.name}", null)
                return
            }
            jobs[requestId] = source
        }

        sendActive = true
        socketExecutor.execute {
            val socket = session.socket
            val channel = session.channel
            val previousTimeout = socket.soTimeout
            var activeRequestId: String? = null
            var sentCount = 0
            val failures = mutableListOf<String>()
            try {
                socket.soTimeout = TimeUnit.MINUTES.toMillis(6).toInt()
                while (true) {
                    val requestId = NativeCore.startNextTransfer()
                    if (requestId.isBlank()) break
                    activeRequestId = requestId
                    val source = jobs[requestId]
                        ?: throw IllegalStateException("Rust scheduler returned an unknown transfer ID")
                    check(NativeCore.markTransferTransferring(requestId)) {
                        "Rust scheduler could not activate the queued transfer"
                    }
                    try {
                        TransferStream.sendFile(channel, source) { progress ->
                            publishWifiEvent(mapOf(
                                "type" to "fileSendProgress",
                                "peerDeviceId" to peerDeviceId,
                                "schedulerTransferId" to requestId,
                                "transferId" to progress.transferId,
                                "transferredBytes" to progress.transferredBytes,
                                "totalBytes" to progress.totalBytes
                            ))
                        }
                        check(NativeCore.finishTransfer(requestId, true)) {
                            "Rust scheduler could not complete the transfer"
                        }
                        sentCount++
                        publishWifiEvent(mapOf(
                            "type" to "fileSendComplete",
                            "peerDeviceId" to peerDeviceId,
                            "schedulerTransferId" to requestId,
                            "fileName" to source.name
                        ))
                    } catch (error: Exception) {
                        NativeCore.finishTransfer(requestId, false)
                        if (error is java.io.IOException) {
                            removePeerSession(peerDeviceId, "Transfer connection interrupted", session)
                        }
                        failures.add(source.name)
                        publishWifiEvent(mapOf(
                            "type" to "fileTransferError",
                            "peerDeviceId" to peerDeviceId,
                            "fileName" to source.name,
                            "message" to (error.message ?: "File send failed")
                        ))
                    } finally {
                        activeRequestId = null
                    }
                }
                TransferStream.sendBatchComplete(channel)
                val summary = if (failures.isEmpty()) {
                    "Sent and verified $sentCount file(s) to ${session.deviceName}"
                } else {
                    "Sent $sentCount file(s) to ${session.deviceName}; failed: ${failures.joinToString()}"
                }
                handler.post { result.success(summary) }
            } catch (error: Exception) {
                activeRequestId?.let { id -> runCatching { NativeCore.finishTransfer(id, false) } }
                runCatching { NativeCore.clearPendingTransfers() }
                runCatching { TransferStream.sendBatchComplete(channel) }
                publishWifiEvent(mapOf(
                    "type" to "fileTransferError",
                    "peerDeviceId" to peerDeviceId,
                    "message" to (error.message ?: "Queued transfer failed")
                ))
                handler.post { result.error("FILE_SEND_FAILED", error.message, null) }
            } finally {
                runCatching { socket.soTimeout = previousTimeout }
                sendActive = false
            }
        }
    }

    private fun startReceiving(peerDeviceId: String, result: MethodChannel.Result) {
        val session = peerSessions[peerDeviceId]
        if (session == null || session.socket.isClosed) {
            result.error("SESSION_NOT_READY", "The selected nearby device is no longer connected", null)
            return
        }
        if (sendActive || !receivingPeers.add(peerDeviceId)) {
            result.error("TRANSFER_BUSY", "A transfer is already active for this device", null)
            return
        }
        result.success("Waiting for incoming files from ${session.deviceName}")
        socketExecutor.execute {
            try {
                val partialDirectory = File(getExternalFilesDir(null) ?: cacheDir, "transfer-parts")
                while (peerSessions[peerDeviceId] === session && !session.socket.isClosed) {
                    val receiveResult = TransferStream.receiveFile(
                        channel = session.channel,
                        partialDirectory = partialDirectory,
                        onOffer = { offer ->
                            val decision = PendingApproval(peerDeviceId, CountDownLatch(1))
                            pendingApprovals[offer.transferId] = decision
                            publishWifiEvent(mapOf(
                                "type" to "incomingFileOffer",
                                "peerDeviceId" to peerDeviceId,
                                "peerName" to session.deviceName,
                                "transferId" to offer.transferId,
                                "fileName" to offer.fileName,
                                "fileSize" to offer.fileSize
                            ))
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
                            publishWifiEvent(mapOf(
                                "type" to "fileReceiveProgress",
                                "peerDeviceId" to peerDeviceId,
                                "transferId" to progress.transferId,
                                "transferredBytes" to progress.transferredBytes,
                                "totalBytes" to progress.totalBytes
                            ))
                        }
                    )
                    when (receiveResult) {
                        is TransferReceiveResult.Published -> publishWifiEvent(mapOf(
                            "type" to "fileReceived",
                            "peerDeviceId" to peerDeviceId,
                            "location" to receiveResult.location
                        ))
                        TransferReceiveResult.Rejected -> Unit
                        TransferReceiveResult.BatchComplete -> break
                    }
                }
            } catch (error: Exception) {
                if (peerSessions[peerDeviceId] === session) {
                    publishWifiEvent(mapOf(
                        "type" to "fileTransferError",
                        "peerDeviceId" to peerDeviceId,
                        "message" to (error.message ?: "Receive session ended")
                    ))
                    removePeerSession(peerDeviceId, "Connection ended", session)
                }
            } finally {
                pendingApprovals.entries
                    .filter { it.value.peerDeviceId == peerDeviceId }
                    .forEach { entry ->
                        entry.value.accepted = false
                        entry.value.latch.countDown()
                        pendingApprovals.remove(entry.key)
                    }
                receivingPeers.remove(peerDeviceId)
                publishWifiEvent(mapOf(
                    "type" to "receiveLoopStopped",
                    "peerDeviceId" to peerDeviceId
                ))
            }
        }
    }

    private fun removePeerSession(
        peerDeviceId: String,
        reason: String,
        expectedSession: PeerSession? = null
    ) {
        val current = peerSessions[peerDeviceId] ?: return
        if (expectedSession != null && current !== expectedSession) return
        if (!peerSessions.remove(peerDeviceId, current)) return
        val removed = current
        runCatching { removed.channel.close() }
        runCatching { removed.socket.close() }
        receivingPeers.remove(peerDeviceId)
        publishWifiEvent(mapOf(
            "type" to "peerSessionClosed",
            "peerDeviceId" to peerDeviceId,
            "peerName" to removed.deviceName,
            "message" to reason,
            "connectedPeerCount" to peerSessions.size
        ))
    }

    private fun closeAppSession() {
        runCatching { appServerSocket?.close() }
        appServerSocket = null
        peerSessions.keys.toList().forEach { removePeerSession(it, "Wi-Fi Direct group disconnected") }
        pendingApprovals.values.forEach { it.accepted = false; it.latch.countDown() }
        pendingApprovals.clear()
        receivingPeers.clear()
        sendActive = false
        synchronized(this) { appSessionStarting = false }
    }

    private fun publishStatus(message: String) {
        handler.post { eventSink?.success(mapOf("type" to "status", "message" to message)) }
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
        startDiscoveryService(DiscoveryForegroundService.ACTION_STOP_P2P)
        if (wifiReceiverRegistered) {
            wifiP2pReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
        }
        wifiReceiverRegistered = false
        wifiP2pReceiver = null
        wifiP2pManager = null
        wifiP2pChannel = null
    }

    private fun stopDiscovery() {
        startDiscoveryService(DiscoveryForegroundService.ACTION_STOP_BLE)
    }

    override fun onDestroy() {
        serviceEventReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
        serviceEventReceiver = null
        if (wifiReceiverRegistered) {
            wifiP2pReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
            wifiReceiverRegistered = false
        }
        closeAppSession()
        socketExecutor.shutdownNow()
        super.onDestroy()
    }
}
