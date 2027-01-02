use std::time::Duration;

/// A stable identifier scoped to the current discovery session.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct DeviceId(pub String);

/// Current presence state reported by a platform discovery adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PresenceState {
    Available,
    Unavailable,
}

/// Direct transports actually supported by a discovered peer.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct TransportCapabilities {
    pub wifi_direct: bool,
    pub wifi_aware: bool,
    pub bluetooth_file_transfer: bool,
}

/// A peer discovered through a supported and recognized protocol.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NearbyDevice {
    pub id: DeviceId,
    pub display_name: String,
    pub presence: PresenceState,
    pub transports: TransportCapabilities,
}

/// Product decision: peers expire after ten seconds without a valid presence
/// update. The platform adapter is responsible for supplying timestamps.
pub const PEER_EXPIRY: Duration = Duration::from_secs(10);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_expiry_is_ten_seconds() {
        assert_eq!(PEER_EXPIRY, Duration::from_secs(10));
    }
}
