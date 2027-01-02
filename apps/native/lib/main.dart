// The Flutter Material library remains the stable cross-platform widget API.
// ignore_for_file: deprecated_member_use

import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const BlitzShareApp());
}

class BlitzShareApp extends StatelessWidget {
  const BlitzShareApp({super.key});

  @override
  Widget build(BuildContext context) {
    const seed = Color(0xFF38BDF8);
    return MaterialApp(
      title: 'BlitzShare',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: seed,
          brightness: Brightness.dark,
          surface: const Color(0xFF111827),
        ),
        scaffoldBackgroundColor: const Color(0xFF090F1A),
        useMaterial3: true,
      ),
      home: const NearbyPage(),
    );
  }
}

class NearbyPeer {
  const NearbyPeer({
    required this.id,
    required this.name,
    required this.rssi,
    this.protocol = 'blitzshare_ble',
  });

  final String id;
  final String name;
  final int rssi;
  final String protocol;

  factory NearbyPeer.fromMap(Map<Object?, Object?> map) => NearbyPeer(
        id: map['id'] as String? ?? 'unknown',
        name: map['name'] as String? ?? 'Nearby device',
        rssi: map['rssi'] as int? ?? -100,
        protocol: map['protocol'] as String? ?? 'blitzshare_ble',
      );
}

class NearbyPage extends StatefulWidget {
  const NearbyPage({super.key});

  @override
  State<NearbyPage> createState() => _NearbyPageState();
}

class _NearbyPageState extends State<NearbyPage> {
  static const _methods = MethodChannel('com.blitzshare/native_discovery');
  static const _events = EventChannel('com.blitzshare/native_discovery/events');

  StreamSubscription<Object?>? _subscription;
  final Map<String, NearbyPeer> _peers = {};
  final Map<String, NearbyPeer> _wifiPeers = {};
  String _status = 'Starting nearby discovery…';
  bool _starting = false;

  @override
  void initState() {
    super.initState();
    _subscription = _events.receiveBroadcastStream().listen(
      _onDiscoveryEvent,
      onError: (Object error) {
        if (mounted) setState(() => _status = 'Discovery error: $error');
      },
    );
    unawaited(_startDiscovery());
  }

  Future<void> _startDiscovery() async {
    if (_starting) return;
    _starting = true;
    try {
      if (!Platform.isAndroid) {
        if (mounted) {
          setState(() => _status =
              'Native discovery adapter is being added for this platform');
        }
        return;
      }
      final permissions = await _requestPermissions();
      if (!permissions) {
        if (mounted) {
          setState(() => _status = 'Bluetooth permissions are required');
        }
        return;
      }
      final result = await _methods.invokeMethod<String>('startDiscovery');
      try {
        await _methods.invokeMethod<String>('startWifiDirectDiscovery');
      } on PlatformException catch (error) {
        if (mounted) setState(() => _status = 'BLE active · Wi-Fi Direct: ${error.message ?? error.code}');
      }
      if (mounted) setState(() => _status = result ?? 'Discovering nearby devices');
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    } finally {
      _starting = false;
    }
  }

  Future<bool> _requestPermissions() async {
    final sdk = await _methods.invokeMethod<int>('getAndroidSdk') ?? 0;
    final requested = <Permission>[];
    if (sdk >= 31) {
      requested.addAll([
        Permission.bluetoothScan,
        Permission.bluetoothAdvertise,
        Permission.bluetoothConnect,
      ]);
    }
    if (sdk >= 33) {
      requested.add(Permission.nearbyWifiDevices);
    } else {
      // Android Wi-Fi Direct peer discovery requires location permission
      // on releases before NEARBY_WIFI_DEVICES was introduced.
      requested.add(Permission.locationWhenInUse);
    }
    final statuses = await requested.request();
    return statuses.values.every((status) => status.isGranted);
  }

  void _onDiscoveryEvent(Object? event) {
    if (!mounted || event is! Map) return;
    final type = event['type'];
    if (type == 'peer') {
      final payload = event['peer'];
      if (payload is Map) {
        final peer = NearbyPeer.fromMap(payload.cast<Object?, Object?>());
        setState(() {
          _peers[peer.id] = peer;
          _status = _peers.isEmpty
              ? 'Discovering nearby devices…'
              : '${_peers.length} device(s) found';
        });
      }
    } else if (type == 'wifiPeer') {
      final payload = event['peer'];
      if (payload is Map) {
        final peer = NearbyPeer.fromMap(payload.cast<Object?, Object?>());
        setState(() => _wifiPeers[peer.id] = peer);
      }
    } else if (type == 'wifiConnecting') {
      setState(() => _status = 'Negotiating Wi-Fi Direct connection…');
    } else if (type == 'wifiConnected') {
      setState(() => _status = 'Wi-Fi Direct link established · secure file session not yet available');
    } else if (type == 'appSessionWaiting') {
      setState(() => _status = 'Wi-Fi Direct ready · waiting for BlitzShare peer');
    } else if (type == 'appSessionReady') {
      final peerName = event['peerName'] as String? ?? 'Nearby device';
      setState(() => _status = 'BlitzShare peer detected: $peerName · secure transfer setup pending');
    } else if (type == 'appSessionFailed') {
      setState(() => _status = 'Wi-Fi Direct connected, but no compatible BlitzShare session: ${event['message'] ?? 'handshake failed'}');
    } else if (type == 'wifiDisconnected') {
      setState(() => _status = 'Wi-Fi Direct connection ended');
    } else if (type == 'expired') {
      final id = event['id'] as String?;
      if (id != null) setState(() => _peers.remove(id));
    } else if (type == 'status') {
      setState(() => _status = event['message'] as String? ?? _status);
    }
  }

  Future<void> _connectWifiDirectPeer(String deviceAddress) async {
    try {
      final message = await _methods.invokeMethod<String>(
        'connectWifiDirectPeer',
        {'deviceAddress': deviceAddress},
      );
      if (mounted) setState(() => _status = message ?? 'Connecting over Wi-Fi Direct…');
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    }
  }

  @override
  void dispose() {
    _subscription?.cancel();
    unawaited(_methods.invokeMethod<void>('stopDiscovery'));
    unawaited(_methods.invokeMethod<void>('stopWifiDirectDiscovery'));
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final allPeers = <String, NearbyPeer>{..._peers, ..._wifiPeers};
    final peers = allPeers.values.toList()
      ..sort((a, b) => b.rssi.compareTo(a.rssi));
    return Scaffold(
      appBar: AppBar(
        title: const Text('BlitzShare',
            style: TextStyle(fontWeight: FontWeight.w700)),
        actions: [
          IconButton(
            tooltip: 'Settings',
            onPressed: () {},
            icon: const Icon(Icons.settings_outlined),
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('Nearby devices',
                                style: Theme.of(context)
                                    .textTheme
                                    .headlineMedium
                                    ?.copyWith(fontWeight: FontWeight.w700)),
                            const SizedBox(height: 6),
                            Text(_status,
                                style: TextStyle(
                                    color: colors.onSurfaceVariant)),
                          ],
                        ),
                      ),
                      const _VisibilityChip(),
                    ],
                  ),
                  const SizedBox(height: 24),
                  Expanded(
                    child: peers.isEmpty
                        ? _EmptyDiscovery(status: _status)
                        : ListView.separated(
                            itemCount: peers.length,
                            separatorBuilder: (_, __) =>
                                const SizedBox(height: 10),
                            itemBuilder: (context, index) {
                              final peer = peers[index];
                              return Container(
                                decoration: BoxDecoration(
                                  color: colors.surfaceContainer,
                                  borderRadius: BorderRadius.circular(16),
                                  border: Border.all(
                                      color: colors.outlineVariant),
                                ),
                                child: ListTile(
                                  leading: const CircleAvatar(
                                    child: Icon(Icons.devices_rounded),
                                  ),
                                  title: Text(peer.name),
                                  subtitle: Text(peer.protocol == 'wifi_direct'
                                      ? 'Wi-Fi Direct peer · BlitzShare support not verified'
                                      : 'BlitzShare · Signal ${peer.rssi} dBm'),
                                  trailing: const Icon(Icons.near_me_outlined),
                                  onTap: _wifiPeers.containsKey(peer.id)
                                      ? () => _connectWifiDirectPeer(peer.id)
                                      : null,
                                ),
                              );
                            },
                          ),
                  ),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: null,
                      icon: const Icon(Icons.send_rounded),
                      label: const Text('Choose files to send'),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Center(
                    child: Text(
                      'Offline sharing · No hotspot · No internet',
                      style: Theme.of(context).textTheme.labelMedium?.copyWith(
                            color: colors.onSurfaceVariant,
                          ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _EmptyDiscovery extends StatelessWidget {
  const _EmptyDiscovery({required this.status});

  final String status;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
      decoration: BoxDecoration(
        color: colors.surfaceContainer,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: colors.outlineVariant),
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(Icons.radar_rounded, size: 42, color: colors.primary),
          const SizedBox(height: 14),
          const Text('Looking for nearby BlitzShare devices',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
          const SizedBox(height: 8),
          Text(status,
              textAlign: TextAlign.center,
              style: TextStyle(color: colors.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _VisibilityChip extends StatelessWidget {
  const _VisibilityChip();

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: colors.primaryContainer,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.visibility_outlined, size: 16, color: colors.primary),
          const SizedBox(width: 7),
          Text('Everyone',
              style: TextStyle(
                  color: colors.onPrimaryContainer,
                  fontWeight: FontWeight.w600)),
        ],
      ),
    );
  }
}
