// The Flutter Material library remains the stable cross-platform widget API.
// ignore_for_file: deprecated_member_use

import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:file_picker/file_picker.dart';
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

class ConnectedPeer {
  const ConnectedPeer({
    required this.id,
    required this.name,
    required this.fingerprint,
    required this.firstContact,
  });

  final String id;
  final String name;
  final String fingerprint;
  final bool firstContact;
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
  final Map<String, ConnectedPeer> _connectedPeers = {};
  String? _selectedPeerId;
  String? _receivingPeerId;
  String _status = 'Starting nearby discovery…';
  bool _starting = false;
  bool _sessionReady = false;
  bool _isGroupOwner = false;
  bool _receiving = false;
  bool _sending = false;
  double? _transferProgress;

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
          setState(() => _status = 'Nearby Wi-Fi permission is required for Wi-Fi Direct discovery');
        }
        return;
      }
      String? bleStatus;
      try {
        bleStatus = await _methods.invokeMethod<String>('startDiscovery');
      } on PlatformException catch (error) {
        bleStatus = 'BLE unavailable: ${error.message ?? error.code}';
      }
      try {
        await _methods.invokeMethod<String>('startWifiDirectDiscovery');
        if (mounted) {
          setState(() => _status = bleStatus == null
              ? 'Discovering nearby BlitzShare devices'
              : '$bleStatus · Wi-Fi Direct discovery active');
        }
      } on PlatformException catch (error) {
        if (mounted) {
          setState(() => _status = '${bleStatus ?? 'BLE discovery active'} · Wi-Fi Direct: ${error.message ?? error.code}');
        }
      }
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    } finally {
      _starting = false;
    }
  }

  Future<bool> _requestPermissions() async {
    final sdk = await _methods.invokeMethod<int>('getAndroidSdk') ?? 0;
    // Wi-Fi Direct is the required transport permission. BLE is an
    // independent discovery hint and must not prevent P2P discovery if denied.
    final wifiPermission = sdk >= 33
        ? Permission.nearbyWifiDevices
        : Permission.locationWhenInUse;
    final wifiStatus = await wifiPermission.request();
    if (!wifiStatus.isGranted) return false;

    if (sdk >= 33) {
      // Optional: makes the ongoing discovery notification visible in the shade.
      await Permission.notification.request();
    }
    if (sdk >= 31) {
      await [
        Permission.bluetoothScan,
        Permission.bluetoothAdvertise,
        Permission.bluetoothConnect,
      ].request();
    }
    if (sdk <= 28) {
      final storageStatus = await Permission.storage.request();
      if (!storageStatus.isGranted) return false;
    }
    return true;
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
      _isGroupOwner = event['isGroupOwner'] == true;
      setState(() => _status = _isGroupOwner
          ? 'This device is hosting a nearby group'
          : 'Wi-Fi Direct link established · secure file session not yet available');
    } else if (type == 'appSessionWaiting') {
      setState(() => _status = 'Wi-Fi Direct ready · waiting for BlitzShare peer');
    } else if (type == 'appSessionReady') {
      final peerId = event['peerDeviceId'] as String?;
      final peerName = event['peerName'] as String? ?? 'Nearby device';
      final firstContact = event['firstContact'] == true;
      final fingerprint = event['peerFingerprint'] as String? ?? '';
      if (peerId != null) {
        setState(() {
          _connectedPeers[peerId] = ConnectedPeer(
            id: peerId,
            name: peerName,
            fingerprint: fingerprint,
            firstContact: firstContact,
          );
          _selectedPeerId ??= peerId;
          _sessionReady = _connectedPeers.isNotEmpty;
          _status = 'Secure link with ${_connectedPeers.length} device(s)';
        });
      }
      if (firstContact && mounted) {
        unawaited(showDialog<void>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: const Text('New nearby device'),
            content: Text(
              'BlitzShare has saved this device identity for future connections. '
              'No PIN is used. The first connection cannot independently detect a man-in-the-middle attack. '
              'If you want to verify this device out of band, compare this fingerprint:\\n\\n$fingerprint',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(dialogContext),
                child: const Text('Continue'),
              ),
            ],
          ),
        ));
      }
    } else if (type == 'appSessionFailed') {
      setState(() {
        _sessionReady = _connectedPeers.isNotEmpty;
        _status = 'Nearby session failed: ${event['message'] ?? 'handshake failed'}';
      });
    } else if (type == 'peerSessionClosed') {
      final peerId = event['peerDeviceId'] as String?;
      if (peerId != null) {
        setState(() {
          _connectedPeers.remove(peerId);
          if (_selectedPeerId == peerId) {
            _selectedPeerId = _connectedPeers.isEmpty ? null : _connectedPeers.keys.first;
          }
          _sessionReady = _connectedPeers.isNotEmpty;
          if (_receivingPeerId == peerId) {
            _receivingPeerId = null;
            _receiving = false;
          }
          _status = '${event['peerName'] ?? 'Nearby device'} disconnected';
        });
      }
    } else if (type == 'wifiDisconnected') {
      setState(() {
        _connectedPeers.clear();
        _selectedPeerId = null;
        _isGroupOwner = false;
        _sessionReady = false;
        _receiving = false;
        _receivingPeerId = null;
        _status = 'Wi-Fi Direct connection ended';
      });
    } else if (type == 'incomingFileOffer') {
      setState(() => _transferProgress = 0);
      unawaited(_handleIncomingFileOffer(event));
    } else if (type == 'fileSendProgress' || type == 'fileReceiveProgress') {
      final done = (event['transferredBytes'] as num?)?.toInt() ?? 0;
      final total = (event['totalBytes'] as num?)?.toInt() ?? 0;
      final percent = total == 0 ? 100 : (done * 100 / total).clamp(0, 100).round();
      setState(() {
        _transferProgress = total == 0 ? 1 : done / total;
        _status = 'Transferring file · $percent%';
      });
    } else if (type == 'fileSendComplete') {
      setState(() { _transferProgress = 1; _status = 'Sent and verified: ${event['fileName'] ?? 'file'}'; });
    } else if (type == 'fileReceived') {
      setState(() { _transferProgress = 1; _status = 'File verified and saved to Downloads/BlitzShare'; });
    } else if (type == 'fileTransferError') {
      setState(() { _sending = false; _status = 'Transfer error: ${event['message'] ?? 'unknown error'}'; });
    } else if (type == 'receiveLoopStopped') {
      final peerId = event['peerDeviceId'] as String?;
      setState(() {
        if (_receivingPeerId == peerId) {
          _receiving = false;
          _receivingPeerId = null;
        }
      });
    } else if (type == 'expired') {
      final id = event['id'] as String?;
      if (id != null) setState(() => _peers.remove(id));
    } else if (type == 'wifiPeerExpired') {
      final id = event['id'] as String?;
      if (id != null) setState(() => _wifiPeers.remove(id));
    } else if (type == 'status') {
      setState(() => _status = event['message'] as String? ?? _status);
    }
  }

  Future<void> _pickAndSendFiles() async {
    final peerId = _selectedPeerId;
    if (!_sessionReady || peerId == null || _sending || _receiving) return;
    final files = await FilePicker.pickFiles();
    if (files.isEmpty) return;
    setState(() { _sending = true; _transferProgress = 0; _status = 'Preparing selected files…'; });
    try {
      final paths = files.map((file) => file.path).whereType<String>().toList();
      if (paths.length != files.length) {
        throw Exception('One or more selected files could not be accessed');
      }
      await _methods.invokeMethod<String>('sendFiles', {'paths': paths, 'peerId': peerId});
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    } catch (error) {
      if (mounted) setState(() => _status = 'Send failed: $error');
    } finally {
      if (mounted) setState(() { _sending = false; _transferProgress = null; });
    }
  }

  Future<void> _startReceiving() async {
    final peerId = _selectedPeerId;
    if (!_sessionReady || peerId == null || _sending || _receiving) return;
    try {
      final message = await _methods.invokeMethod<String>('startReceiving', {'peerId': peerId});
      if (mounted) setState(() { _receiving = true; _receivingPeerId = peerId; _transferProgress = null; _status = message ?? 'Waiting for incoming files…'; });
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    }
  }

  Future<void> _handleIncomingFileOffer(Map<Object?, Object?> event) async {
    final id = event['transferId'] as String?;
    if (id == null || !mounted) return;
    final name = event['fileName'] as String? ?? 'Unnamed file';
    final size = (event['fileSize'] as num?)?.toInt() ?? 0;
    final sender = event['peerName'] as String? ?? 'nearby BlitzShare device';
    final accepted = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Incoming file'),
        content: Text('$name\n${_formatBytes(size)}\n\nAccept this file from $sender?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Reject')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, true), child: const Text('Accept')),
        ],
      ),
    ) ?? false;
    try {
      await _methods.invokeMethod<bool>('respondIncomingTransfer', {
        'transferId': id,
        'accepted': accepted,
      });
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    }
  }

  String _formatBytes(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  }

  Future<void> _disconnectPeer() async {
    try {
      await _methods.invokeMethod<String>('disconnectPeer');
      if (mounted) {
        setState(() {
          _sessionReady = false;
          _connectedPeers.clear();
          _selectedPeerId = null;
          _isGroupOwner = false;
          _receiving = false;
          _receivingPeerId = null;
          _sending = false;
          _transferProgress = null;
          _status = 'Disconnected';
        });
      }
    } on PlatformException catch (error) {
      if (mounted) setState(() => _status = error.message ?? error.code);
    }
  }

  Future<void> _connectWifiDirectPeer(String deviceAddress) async {
    if (_connectedPeers.containsKey(deviceAddress)) {
      setState(() {
        _selectedPeerId = deviceAddress;
        _status = 'Selected ${_connectedPeers[deviceAddress]!.name}';
      });
      return;
    }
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
          if (_sessionReady)
            IconButton(
              tooltip: 'Disconnect',
              onPressed: _disconnectPeer,
              icon: const Icon(Icons.link_off_rounded),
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
                  if (_transferProgress != null) ...[
                    LinearProgressIndicator(value: _transferProgress),
                    const SizedBox(height: 12),
                  ],
                  if (_connectedPeers.isNotEmpty) ...[
                    Text(
                      'Connected devices',
                      style: Theme.of(context).textTheme.labelLarge?.copyWith(
                            color: colors.onSurfaceVariant,
                            fontWeight: FontWeight.w600,
                          ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: _connectedPeers.values.map((peer) => ChoiceChip(
                        label: Text(peer.name),
                        selected: _selectedPeerId == peer.id,
                        onSelected: _sending || _receiving ? null : (_) => setState(() {
                          _selectedPeerId = peer.id;
                          _status = 'Selected ${peer.name}';
                        }),
                      )).toList(),
                    ),
                    const SizedBox(height: 14),
                  ],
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
                                  trailing: Icon(_connectedPeers.containsKey(peer.id)
                                      ? Icons.check_circle_rounded
                                      : Icons.near_me_outlined),
                                  selected: _connectedPeers.containsKey(peer.id) &&
                                      _selectedPeerId == peer.id,
                                  onTap: _connectedPeers.containsKey(peer.id)
                                      ? () => _connectWifiDirectPeer(peer.id)
                                      : (_wifiPeers.containsKey(peer.id) &&
                                              !_isGroupOwner &&
                                              !_sessionReady
                                          ? () => _connectWifiDirectPeer(peer.id)
                                          : null),
                                ),
                              );
                            },
                          ),
                  ),
                  Row(
                    children: [
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: _sessionReady && !_sending && !_receiving
                              ? _pickAndSendFiles
                              : null,
                          icon: const Icon(Icons.send_rounded),
                          label: Text(_sending ? 'Sending…' : 'Send files'),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _sessionReady && !_sending && !_receiving
                              ? _startReceiving
                              : null,
                          icon: const Icon(Icons.download_rounded),
                          label: Text(_receiving ? 'Receiving…' : 'Receive files'),
                        ),
                      ),
                    ],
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
