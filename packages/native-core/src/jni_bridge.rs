use crate::discovery::TransportCapabilities;
use crate::transport::{negotiate_direct_transport, DirectTransport};
use crate::transfer::{ScheduledTransfer, TransferScheduler, TransferStatus};
use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jint, jlong, jstring, JNI_FALSE, JNI_TRUE};
use std::sync::{Mutex, OnceLock};
use jni::JNIEnv;

static TRANSFER_SCHEDULER: OnceLock<Mutex<TransferScheduler>> = OnceLock::new();

fn scheduler() -> &'static Mutex<TransferScheduler> {
    TRANSFER_SCHEDULER.get_or_init(|| Mutex::new(TransferScheduler::default()))
}

fn java_string(env: &mut JNIEnv<'_>, value: &JString<'_>) -> Option<String> {
    env.get_string(value).ok().map(Into::into)
}

fn to_java_string(env: &mut JNIEnv<'_>, value: &str) -> jstring {
    env.new_string(value)
        .map(JString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeVersion(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
) -> jstring {
    to_java_string(&mut env, env!("CARGO_PKG_VERSION"))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeNegotiateTransport(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
    local_wifi_direct: jboolean,
    local_wifi_aware: jboolean,
    remote_wifi_direct: jboolean,
    remote_wifi_aware: jboolean,
) -> jstring {
    let local = TransportCapabilities {
        wifi_direct: local_wifi_direct != JNI_FALSE,
        wifi_aware: local_wifi_aware != JNI_FALSE,
        bluetooth_file_transfer: false,
    };
    let remote = TransportCapabilities {
        wifi_direct: remote_wifi_direct != JNI_FALSE,
        wifi_aware: remote_wifi_aware != JNI_FALSE,
        bluetooth_file_transfer: false,
    };

    let selected = match negotiate_direct_transport(&local, &remote) {
        Ok(DirectTransport::WifiDirect) => "wifi_direct",
        Ok(DirectTransport::WifiAware) => "wifi_aware",
        Err(_) => "none",
    };
    to_java_string(&mut env, selected)
}


#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeQueueTransfer(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
    request_id: JString<'_>,
    peer_id: JString<'_>,
    file_name: JString<'_>,
    file_size: jlong,
) -> jboolean {
    let (Some(request_id), Some(peer_id), Some(file_name)) = (
        java_string(&mut env, &request_id),
        java_string(&mut env, &peer_id),
        java_string(&mut env, &file_name),
    ) else {
        return JNI_FALSE;
    };
    if file_size < 0 || file_name.is_empty() {
        return JNI_FALSE;
    }
    let transfer = ScheduledTransfer {
        request_id,
        peer: crate::discovery::DeviceId(peer_id),
        file_name,
        file_size: file_size as u64,
        status: TransferStatus::Queued,
    };
    match scheduler().lock() {
        Ok(mut queue) => if queue.enqueue(transfer) { JNI_TRUE } else { JNI_FALSE },
        Err(_) => JNI_FALSE,
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeStartNextTransfer(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
) -> jstring {
    let next = scheduler().lock().ok().and_then(|mut queue| queue.start_next());
    to_java_string(&mut env, next.map(|job| job.request_id).unwrap_or_default().as_str())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeMarkTransferTransferring(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
    request_id: JString<'_>,
) -> jboolean {
    let Some(request_id) = java_string(&mut env, &request_id) else {
        return JNI_FALSE;
    };
    match scheduler().lock() {
        Ok(mut queue) => if queue.mark_transferring(&request_id) { JNI_TRUE } else { JNI_FALSE },
        Err(_) => JNI_FALSE,
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeFinishTransfer(
    mut env: JNIEnv<'_>,
    _this: JObject<'_>,
    request_id: JString<'_>,
    success: jboolean,
) -> jboolean {
    let Some(request_id) = java_string(&mut env, &request_id) else {
        return JNI_FALSE;
    };
    match scheduler().lock() {
        Ok(mut queue) => if queue.finish(&request_id, success != JNI_FALSE) { JNI_TRUE } else { JNI_FALSE },
        Err(_) => JNI_FALSE,
    }
}


#[unsafe(no_mangle)]
pub extern "system" fn Java_com_example_blitzshare_NativeCore_nativeClearPendingTransfers(
    _env: JNIEnv<'_>,
    _this: JObject<'_>,
) -> jint {
    scheduler()
        .lock()
        .map(|mut queue| queue.clear_pending() as jint)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn android_bridge_transport_policy_is_direct_only() {
        let local = TransportCapabilities {
            wifi_direct: true,
            wifi_aware: false,
            bluetooth_file_transfer: false,
        };
        let remote = local.clone();
        assert_eq!(
            negotiate_direct_transport(&local, &remote),
            Ok(DirectTransport::WifiDirect)
        );
    }
}
