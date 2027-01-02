//! Portable domain layer for BlitzShare's native application.
//!
//! OS discovery and peer-to-peer transports belong in platform adapters.
//! This crate deliberately does not pretend to discover devices until those
//! adapters are implemented and connected.

pub mod discovery;
pub mod jni_bridge;
pub mod transfer;
pub mod transport;

pub use discovery::{DeviceId, NearbyDevice, PresenceState, TransportCapabilities};
pub use transfer::{IncomingRequest, TransferDirection, TransferStatus};
pub use transport::{negotiate_direct_transport, DirectTransport, NegotiationError};
