package com.example.blitzshare

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Keeps the app process in foreground-service priority while nearby discovery
 * is active. The Activity currently owns the BLE/P2P callbacks; this service
 * does not claim to restart discovery after process death.
 */
class DiscoveryForegroundService : Service() {
    companion object {
        private const val CHANNEL_ID = "blitzshare_nearby_discovery"
        private const val NOTIFICATION_ID = 42620
        const val ACTION_STOP = "com.blitzshare.discovery.STOP"
    }

    override fun onCreate() {
        super.onCreate()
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
        if (intent?.action == ACTION_STOP) {
            stopForeground(true)
            stopSelf(startId)
            return START_NOT_STICKY
        }

        val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }.setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("BlitzShare nearby discovery")
            .setContentText("Balanced discovery is active")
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
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
