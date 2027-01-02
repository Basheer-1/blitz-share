use crate::discovery::TransportCapabilities;
use crate::transport::{negotiate_direct_transport, DirectTransport};
use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jstring, JNI_FALSE};
use jni::JNIEnv;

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
