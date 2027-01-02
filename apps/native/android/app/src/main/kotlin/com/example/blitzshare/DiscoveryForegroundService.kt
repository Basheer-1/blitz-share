package com.example.blitzshare

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.BroadcastReceiver
import android.content.pm.ServiceInfo
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pDeviceList
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.ParcelUuid
import java.util.UUID

/**
 * Owns balanced BLE and Wi-Fi Direct peer discovery independently of the
 * Activity. Discovery state survives Activity recreation and can be restored
 * when Android restarts this sticky service. Force-stop/task removal stops it.
 */
class DiscoveryForegroundService : Service() {
    companion object {
        private const val CHANNEL_ID = "blitzshare_nearby_discovery"
        private const val NOTIFICATION_ID = 42620
        private const val PREFS = "blitzshare_discovery_state"
        private const val BLE_ACTIVE = "ble_active"
        private const val P2P_ACTIVE = "p2p_active"
        private const val PEER_TIMEOUT_MS = 10_000L
        private val SERVICE_UUID = UUID.fromString("b17a5a11-2b51-4a55-9f44-6c69747a7368")

        const val ACTION_START_BLE = "com.blitzshare.discovery.START_BLE"
        const val ACTION_START_P2P = "com.blitzshare.discovery.START_P2P"
        const val ACTION_STOP_BLE = "com.blitzshare.discovery.STOP_BLE"
        const val ACTION_STOP_P2P = "com.blitzshare.discovery.STOP_P2P"
        const val ACTION_SNAPSHOT = "com.blitzshare.discovery.SNAPSHOT"
        const val ACTION_STOP_ALL = "com.blitzshare.discovery.STOP_ALL"
        const val ACTION_EVENT = "com.blitzshare.discovery.EVENT"
        const val EXTRA_EVENT_TYPE = "event_type"
    }

    private val handler = Handler(Looper.getMainLooper())
    private val preferences by lazy { getSharedPreferences(PREFS, Context.MODE_PRIVATE) }
    private val lastSeen = mutableMapOf<String, Long>()
    private val blePeerCache = mutableMapOf<String, Map<String, Any?>>()
    private val wifiPeerCache = mutableMapOf<String, Map<String, Any?>>()
    private var expiryTask: Runnable? = null
    private var scanCallback: ScanCallback? = null
    private var advertiseCallback: AdvertiseCallback? = null
    private var scanner: android.bluetooth.le.BluetoothLeScanner? = null
    private var advertiser: android.bluetooth.le.BluetoothLeAdvertiser? = null
    private var p2pManager: WifiP2pManager? = null
    private var p2pChannel: WifiP2pManager.Channel? = null
    private var p2pReceiver: BroadcastReceiver? = null
    private var p2pReceiverRegistered = false
    private var bleActive = false
    private var p2pActive = false

    override fun onCreate() {
        super.onCreate()
        bleActive = preferences.getBoolean(BLE_ACTIVE, false)
        p2pActive = preferences.getBoolean(P2P_ACTIVE, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Nearby discovery",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps BlitzShare nearby discovery active while the app is in the background"
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            bleActive = preferences.getBoolean(BLE_ACTIVE, false)
            p2pActive = preferences.getBoolean(P2P_ACTIVE, false)
        } else {
            when (intent.action) {
                ACTION_START_BLE -> bleActive = true
                ACTION_START_P2P -> p2pActive = true
                ACTION_STOP_BLE -> bleActive = false
                ACTION_STOP_P2P -> p2pActive = false
                ACTION_STOP_ALL -> {
                    bleActive = false
                    p2pActive = false
                }
                ACTION_SNAPSHOT -> Unit
            }
        }
        persistState()

        if (bleActive || p2pActive) {
            startForegroundCompat()
            if (bleActive) startBleDiscovery()
            if (p2pActive) startWifiDirectDiscovery()
            if (intent?.action == ACTION_SNAPSHOT) sendSnapshot()
            return START_STICKY
        }

        stopBleDiscovery()
        stopWifiDirectDiscovery()
        stopForeground(true)
        if (intent?.action != ACTION_SNAPSHOT) stopSelf(startId)
        return START_NOT_STICKY
    }

    private fun startForegroundCompat() {
        val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }.setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("BlitzShare nearby discovery")
            .setContentText("Balanced nearby discovery is active")
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startBleDiscovery() {
        if (scanCallback != null || advertiseCallback != null) return
        try {
            val adapter = (getSystemService(BLUETOOTH_SERVICE) as BluetoothManager).adapter
            if (adapter == null || !adapter.isEnabled) {
                emit("status", "Bluetooth is unavailable or turned off")
                return
            }
            scanner = adapter.bluetoothLeScanner
            advertiser = adapter.bluetoothLeAdvertiser
            val bleScanner = scanner ?: run {
                emit("status", "BLE scanning is not supported on this device")
                return
            }
            val bleAdvertiser = advertiser ?: run {
                emit("status", "BLE advertising is not supported on this device")
                return
            }

            val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE_UUID)).build()
            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
                .build()
            val scan = object : ScanCallback() {
                override fun onScanResult(callbackType: Int, result: ScanResult) = publishBlePeer(result)
                override fun onBatchScanResults(results: MutableList<ScanResult>) =
                    results.forEach(::publishBlePeer)
                override fun onScanFailed(errorCode: Int) =
                    emit("status", "BLE scan failed (code $errorCode)")
            }
            scanCallback = scan
            bleScanner.startScan(listOf(filter), settings, scan)

            val advertiseSettings = AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_LOW)
                .setConnectable(false)
                .build()
            val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE_UUID)).build()
            val response = AdvertiseData.Builder().setIncludeDeviceName(true).build()
            val advertise = object : AdvertiseCallback() {
                override fun onStartSuccess(settingsInEffect: AdvertiseSettings) =
                    emit("status", "Discovering nearby BlitzShare devices")
                override fun onStartFailure(errorCode: Int) =
                    emit("status", "BLE advertising failed (code $errorCode)")
            }
            advertiseCallback = advertise
            bleAdvertiser.startAdvertising(advertiseSettings, data, response, advertise)
            scheduleExpiry()
        } catch (security: SecurityException) {
            emit("status", "Bluetooth permission is missing; BLE discovery is paused")
            stopBleDiscovery()
        } catch (error: Exception) {
            emit("status", "BLE discovery could not start: ${error.message ?: "unknown error"}")
            stopBleDiscovery()
        }
    }

    private fun publishBlePeer(result: ScanResult) {
        try {
            val device = result.device
            val id = device.address
            val name = result.scanRecord?.deviceName
                ?: runCatching { device.name }.getOrNull()
                ?: "Android device"
            lastSeen[id] = System.currentTimeMillis()
            val peer = mapOf<String, Any?>("id" to id, "name" to name, "rssi" to result.rssi)
            blePeerCache[id] = peer
            emit("peer", peer)
        } catch (_: SecurityException) {
            emit("status", "Bluetooth Connect permission is needed to show nearby device names")
        }
    }

    private fun scheduleExpiry() {
        expiryTask?.let(handler::removeCallbacks)
        val task = object : Runnable {
            override fun run() {
                val cutoff = System.currentTimeMillis() - PEER_TIMEOUT_MS
                val expired = lastSeen.filterValues { it < cutoff }.keys.toList()
                expired.forEach { id ->
                    lastSeen.remove(id)
                    emit("expired", mapOf("id" to id))
                }
                if (bleActive) handler.postDelayed(this, 2_000L)
            }
        }
        expiryTask = task
        handler.postDelayed(task, 2_000L)
    }

    private fun stopBleDiscovery() {
        expiryTask?.let(handler::removeCallbacks)
        expiryTask = null
        scanCallback?.let { runCatching { scanner?.stopScan(it) } }
        advertiseCallback?.let { runCatching { advertiser?.stopAdvertising(it) } }
        scanCallback = null
        advertiseCallback = null
        scanner = null
        advertiser = null
        lastSeen.keys.toList().forEach { emit("expired", mapOf("id" to it)) }
        lastSeen.clear()
        blePeerCache.clear()
    }

    private fun startWifiDirectDiscovery() {
        if (p2pReceiverRegistered) return
        try {
            val manager = getSystemService(WIFI_P2P_SERVICE) as? WifiP2pManager
                ?: run {
                    emit("status", "Wi-Fi Direct is not available on this device")
                    return
                }
            val channel = manager.initialize(this, mainLooper) {
                emit("status", "Wi-Fi Direct channel disconnected; discovery needs to restart")
            }
            p2pManager = manager
            p2pChannel = channel
            val filter = IntentFilter(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION)
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action == WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION) {
                        requestWifiPeers()
                    }
                }
            }
            p2pReceiver = receiver
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(receiver, filter)
            }
            p2pReceiverRegistered = true
            manager.discoverPeers(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() = emit("status", "Balanced Wi-Fi Direct discovery is active")
                override fun onFailure(reason: Int) = emit(
                    "status",
                    "Wi-Fi Direct discovery failed (code $reason)"
                )
            })
            requestWifiPeers()
        } catch (security: SecurityException) {
            emit("status", "Nearby Wi-Fi permission is missing; Wi-Fi Direct discovery is paused")
            stopWifiDirectDiscovery()
        } catch (error: Exception) {
            emit("status", "Wi-Fi Direct discovery could not start: ${error.message ?: "unknown error"}")
            stopWifiDirectDiscovery()
        }
    }

    private fun requestWifiPeers() {
        val manager = p2pManager ?: return
        val channel = p2pChannel ?: return
        try {
            manager.requestPeers(channel) { peers: WifiP2pDeviceList ->
                val current = peers.deviceList.associate { device ->
                    device.deviceAddress to mapOf<String, Any?>(
                        "id" to device.deviceAddress,
                        "name" to device.deviceName.ifBlank { "Wi-Fi Direct device" },
                        "status" to device.status,
                        "statusLabel" to wifiDeviceStatus(device.status),
                        "protocol" to "wifi_direct"
                    )
                }
                (wifiPeerCache.keys - current.keys).forEach { id ->
                    emit("wifiPeerExpired", mapOf("id" to id))
                }
                wifiPeerCache.clear()
                wifiPeerCache.putAll(current)
                current.values.forEach { emit("wifiPeer", it) }
            }
        } catch (_: SecurityException) {
            emit("status", "Nearby Wi-Fi permission is missing")
        }
    }

    private fun stopWifiDirectDiscovery() {
        val manager = p2pManager
        val channel = p2pChannel
        if (manager != null && channel != null) {
            runCatching {
                manager.stopPeerDiscovery(channel, object : WifiP2pManager.ActionListener {
                    override fun onSuccess() {}
                    override fun onFailure(reason: Int) {}
                })
            }
        }
        if (p2pReceiverRegistered) {
            p2pReceiver?.let { runCatching { unregisterReceiver(it) } }
        }
        p2pReceiverRegistered = false
        p2pReceiver = null
        p2pManager = null
        p2pChannel = null
        wifiPeerCache.keys.toList().forEach { id ->
            emit("wifiPeerExpired", mapOf("id" to id))
        }
        wifiPeerCache.clear()
    }

    private fun wifiDeviceStatus(status: Int): String = when (status) {
        WifiP2pDevice.AVAILABLE -> "Available"
        WifiP2pDevice.INVITED -> "Invited"
        WifiP2pDevice.CONNECTED -> "Connected"
        WifiP2pDevice.FAILED -> "Failed"
        WifiP2pDevice.UNAVAILABLE -> "Unavailable"
        else -> "Unknown"
    }

    private fun emit(type: String, message: String) = emit(type, mapOf("message" to message))

    private fun emit(type: String, fields: Map<String, Any?> = emptyMap()) {
        val event = Intent(ACTION_EVENT).setPackage(packageName).putExtra(EXTRA_EVENT_TYPE, type)
        fields.forEach { (key, value) ->
            when (value) {
                is String -> event.putExtra(key, value)
                is Int -> event.putExtra(key, value)
                is Long -> event.putExtra(key, value)
                is Double -> event.putExtra(key, value)
                is Boolean -> event.putExtra(key, value)
            }
        }
        sendBroadcast(event)
    }

    private fun sendSnapshot() {
        blePeerCache.values.forEach { emit("peer", it) }
        if (p2pActive) {
            wifiPeerCache.values.forEach { emit("wifiPeer", it) }
            requestWifiPeers()
        }
    }

    private fun persistState() {
        preferences.edit()
            .putBoolean(BLE_ACTIVE, bleActive)
            .putBoolean(P2P_ACTIVE, p2pActive)
            .apply()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        bleActive = false
        p2pActive = false
        persistState()
        stopBleDiscovery()
        stopWifiDirectDiscovery()
        stopForeground(true)
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        stopBleDiscovery()
        stopWifiDirectDiscovery()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
