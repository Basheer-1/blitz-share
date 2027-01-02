//! Portable domain layer for BlitzShare's native application.
//!
//! OS discovery and peer-to-peer transports belong in platform adapters.
//! The Android adapter calls the direct-transport policy through the JNI bridge.

pub mod discovery;
pub mod jni_bridge;
pub mod transfer;
pub mod transport;

pub use discovery::{DeviceId, NearbyDevice, PresenceState, TransportCapabilities};
pub use transfer::{IncomingRequest, TransferDirection, TransferStatus};
pub use transport::{negotiate_direct_transport, DirectTransport, NegotiationError};
