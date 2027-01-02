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
    }

    private val handler = Handler(Looper.getMainLooper())
    private var eventSink: EventChannel.EventSink? = null
    private var scanner: BluetoothLeScanner? = null
    private var advertiser: BluetoothLeAdvertiser? = null
    private var scanCallback: ScanCallback? = null
    private var advertiseCallback: AdvertiseCallback? = null
    private val lastSeen = mutableMapOf<String, Long>()
    private var expiryTask: Runnable? = null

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
                    "startDiscovery" -> startDiscovery(result)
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

        val callback = object : ScanCallback() {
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

        scanCallback = callback
        try {
            bleScanner.startScan(listOf(filter), settings, callback)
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

        val callback = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
                publishStatus("Discovering nearby BlitzShare devices")
            }

            override fun onStartFailure(errorCode: Int) {
                publishStatus("BLE advertising failed (code $errorCode)")
            }
        }

        advertiseCallback = callback
        try {
            bleAdvertiser.startAdvertising(
                advertiseSettings,
                advertiseData,
                scanResponse,
                callback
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
        super.onDestroy()
    }
}
