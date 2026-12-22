//! Progress reports to the host, which can answer by asking to stop.

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn host_progress(fraction: f64) -> i32;
}

/// Reports the finished fraction of the running job. True means stop now.
/// Only the thread that called into the kernel may use this.
pub fn should_stop(fraction: f64) -> bool {
    #[cfg(target_arch = "wasm32")]
    unsafe {
        host_progress(fraction) != 0
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let _ = fraction;
        false
    }
}
