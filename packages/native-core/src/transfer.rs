use crate::discovery::DeviceId;
use std::collections::{HashMap, VecDeque};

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


/// A queued outgoing transfer. The platform adapter owns the file handle;
/// Rust owns ordering and the bounded active-transfer lifecycle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScheduledTransfer {
    pub request_id: String,
    pub peer: DeviceId,
    pub file_name: String,
    pub file_size: u64,
    pub status: TransferStatus,
}

/// FIFO scheduler shared by platform adapters. The Android v1 policy uses a
/// single active slot; the limit is explicit so later multi-peer work can
/// increase it without changing transfer state semantics.
#[derive(Debug)]
pub struct TransferScheduler {
    pending: VecDeque<ScheduledTransfer>,
    active: Vec<ScheduledTransfer>,
    terminal: HashMap<String, TransferStatus>,
    terminal_order: VecDeque<String>,
    max_active: usize,
}

impl TransferScheduler {
    pub fn new(max_active: usize) -> Self {
        Self {
            pending: VecDeque::new(),
            active: Vec::new(),
            terminal: HashMap::new(),
            terminal_order: VecDeque::new(),
            max_active: max_active.max(1),
        }
    }

    pub fn enqueue(&mut self, mut transfer: ScheduledTransfer) -> bool {
        if transfer.request_id.is_empty()
            || self.pending.iter().any(|item| item.request_id == transfer.request_id)
            || self.active.iter().any(|item| item.request_id == transfer.request_id)
            || self.terminal.contains_key(&transfer.request_id)
        {
            return false;
        }
        transfer.status = TransferStatus::Queued;
        self.pending.push_back(transfer);
        true
    }

    pub fn start_next(&mut self) -> Option<ScheduledTransfer> {
        if self.active.len() >= self.max_active {
            return None;
        }
        let mut transfer = self.pending.pop_front()?;
        transfer.status = TransferStatus::Connecting;
        self.active.push(transfer.clone());
        Some(transfer)
    }

    pub fn mark_transferring(&mut self, request_id: &str) -> bool {
        if let Some(transfer) = self.active.iter_mut().find(|item| item.request_id == request_id) {
            transfer.status = TransferStatus::Transferring;
            return true;
        }
        false
    }

    pub fn finish(&mut self, request_id: &str, success: bool) -> bool {
        let Some(index) = self.active.iter().position(|item| item.request_id == request_id) else {
            return false;
        };
        let transfer = self.active.remove(index);
        let status = if success {
            TransferStatus::Completed
        } else {
            TransferStatus::Failed
        };
        self.terminal.insert(transfer.request_id.clone(), status);
        self.terminal_order.push_back(transfer.request_id);
        while self.terminal_order.len() > 64 {
            if let Some(expired) = self.terminal_order.pop_front() {
                self.terminal.remove(&expired);
            }
        }
        true
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn active_count(&self) -> usize {
        self.active.len()
    }

    pub fn clear_pending(&mut self) -> usize {
        let count = self.pending.len();
        self.pending.clear();
        count
    }

    pub fn status(&self, request_id: &str) -> Option<TransferStatus> {
        self.active.iter()
            .find(|item| item.request_id == request_id)
            .map(|item| item.status)
            .or_else(|| self.pending.iter()
                .find(|item| item.request_id == request_id)
                .map(|item| item.status))
            .or_else(|| self.terminal.get(request_id).copied())
    }
}

impl Default for TransferScheduler {
    fn default() -> Self {
        Self::new(1)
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

    #[test]
    fn scheduler_is_fifo_and_enforces_active_limit() {
        let mut scheduler = TransferScheduler::new(1);
        let job = |id: &str| ScheduledTransfer {
            request_id: id.into(),
            peer: DeviceId("peer-1".into()),
            file_name: format!("{id}.bin"),
            file_size: 42,
            status: TransferStatus::Queued,
        };
        assert!(scheduler.enqueue(job("first")));
        assert!(scheduler.enqueue(job("second")));
        assert_eq!(scheduler.start_next().unwrap().request_id, "first");
        assert_eq!(scheduler.active_count(), 1);
        assert!(scheduler.start_next().is_none());
        assert!(scheduler.finish("first", true));
        assert_eq!(scheduler.start_next().unwrap().request_id, "second");
    }

    #[test]
    fn scheduler_can_clear_unstarted_batch_items_without_aborting_active_transfer() {
        let mut scheduler = TransferScheduler::new(1);
        let job = |id: &str| ScheduledTransfer {
            request_id: id.into(),
            peer: DeviceId("peer-1".into()),
            file_name: format!("{id}.bin"),
            file_size: 42,
            status: TransferStatus::Queued,
        };
        assert!(scheduler.enqueue(job("active")));
        assert!(scheduler.enqueue(job("pending")));
        assert_eq!(scheduler.start_next().unwrap().request_id, "active");
        assert_eq!(scheduler.clear_pending(), 1);
        assert_eq!(scheduler.active_count(), 1);
        assert!(scheduler.finish("active", false));
        assert!(scheduler.start_next().is_none());
    }

    #[test]
    fn scheduler_rejects_duplicate_request_ids() {
        let mut scheduler = TransferScheduler::default();
        let job = ScheduledTransfer {
            request_id: "same-id".into(),
            peer: DeviceId("peer-1".into()),
            file_name: "file.bin".into(),
            file_size: 1,
            status: TransferStatus::Queued,
        };
        assert!(scheduler.enqueue(job.clone()));
        assert!(!scheduler.enqueue(job));
    }

}
