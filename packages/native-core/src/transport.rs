use crate::discovery::TransportCapabilities;

/// Bulk-transfer transports that the app is allowed to negotiate.
///
/// Bluetooth is intentionally excluded: in this product it is used for
/// discovery/control, not as a large-file fallback. Hotspot and cloud relay
/// are also not represented here, so the core cannot silently select them.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DirectTransport {
    WifiDirect,
    WifiAware,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NegotiationError {
    NoCommonDirectTransport,
}

/// Select the best direct transport both peers explicitly advertise.
///
/// Wi-Fi Direct is preferred. Wi-Fi Aware is a fallback only when both
/// platform adapters report it as available. This function never invents
/// transport support from OS names or device types.
pub fn negotiate_direct_transport(
    local: &TransportCapabilities,
    remote: &TransportCapabilities,
) -> Result<DirectTransport, NegotiationError> {
    if local.wifi_direct && remote.wifi_direct {
        return Ok(DirectTransport::WifiDirect);
    }

    if local.wifi_aware && remote.wifi_aware {
        return Ok(DirectTransport::WifiAware);
    }

    Err(NegotiationError::NoCommonDirectTransport)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_wifi_direct_when_both_transports_are_available() {
        let local = TransportCapabilities {
            wifi_direct: true,
            wifi_aware: true,
            bluetooth_file_transfer: true,
        };
        let remote = TransportCapabilities {
            wifi_direct: true,
            wifi_aware: true,
            bluetooth_file_transfer: true,
        };

        assert_eq!(
            negotiate_direct_transport(&local, &remote),
            Ok(DirectTransport::WifiDirect)
        );
    }

    #[test]
    fn falls_back_to_wifi_aware_only_when_both_peers_support_it() {
        let local = TransportCapabilities {
            wifi_direct: true,
            wifi_aware: true,
            bluetooth_file_transfer: false,
        };
        let remote = TransportCapabilities {
            wifi_direct: false,
            wifi_aware: true,
            bluetooth_file_transfer: false,
        };

        assert_eq!(
            negotiate_direct_transport(&local, &remote),
            Ok(DirectTransport::WifiAware)
        );
    }

    #[test]
    fn does_not_fall_back_to_bluetooth_hotspot_or_cloud_relay() {
        let local = TransportCapabilities {
            wifi_direct: false,
            wifi_aware: false,
            bluetooth_file_transfer: true,
        };
        let remote = local.clone();

        assert_eq!(
            negotiate_direct_transport(&local, &remote),
            Err(NegotiationError::NoCommonDirectTransport)
        );
    }

    #[test]
    fn refuses_transport_supported_by_only_one_peer() {
        let local = TransportCapabilities {
            wifi_direct: true,
            wifi_aware: false,
            bluetooth_file_transfer: false,
        };
        let remote = TransportCapabilities::default();

        assert_eq!(
            negotiate_direct_transport(&local, &remote),
            Err(NegotiationError::NoCommonDirectTransport)
        );
    }
}
