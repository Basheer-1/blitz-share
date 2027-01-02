use crate::discovery::DeviceId;

/// Direction of a transfer relative to this device.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferDirection {
    Incoming,
    Outgoing,
}

/// Transfer lifecycle. Pause/cancel are intentionally not exposed as user
/// controls in the initial product requirements.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferStatus {
    AwaitingApproval,
    Queued,
    Connecting,
    Transferring,
    Verifying,
    Completed,
    Failed,
}

/// Metadata shown to the receiver before explicit approval.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IncomingRequest {
    pub request_id: String,
    pub sender: DeviceId,
    pub sender_name: String,
    pub file_name: String,
    pub file_size: u64,
    pub status: TransferStatus,
}

impl IncomingRequest {
    /// New incoming requests always require manual approval.
    pub fn new(
        request_id: String,
        sender: DeviceId,
        sender_name: String,
        file_name: String,
        file_size: u64,
    ) -> Self {
        Self {
            request_id,
            sender,
            sender_name,
            file_name,
            file_size,
            status: TransferStatus::AwaitingApproval,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incoming_request_starts_awaiting_approval() {
        let request = IncomingRequest::new(
            "request-1".into(),
            DeviceId("peer-1".into()),
            "Nearby device".into(),
            "example.pdf".into(),
            1024,
        );
        assert_eq!(request.status, TransferStatus::AwaitingApproval);
    }
}
