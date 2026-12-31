//! Why the kernel aborted, kept in static memory where the host reads it after
//! the trap. A trap itself says no more than "unreachable", which used to make
//! every bug here look like a lack of memory.

use core::fmt::Write;
use core::sync::atomic::{AtomicU32, AtomicUsize, Ordering::*};
use std::panic::PanicHookInfo;

/// An allocation failed where the kernel cannot report it.
pub const MEMORY: u32 = 1;
/// A panic, whose text and location are in `text`.
pub const PANIC: u32 = 2;
const WRITING: u32 = 3;

static KIND: AtomicU32 = AtomicU32::new(0);
static LENGTH: AtomicUsize = AtomicUsize::new(0);
static mut TEXT: [u8; 400] = [0; 400];

/// Records what aborts this module from now on, on every thread.
pub fn watch() {
    std::panic::set_hook(Box::new(on_panic));
    #[cfg(target_arch = "wasm32")]
    std::alloc::set_alloc_error_hook(|_| record(MEMORY, format_args!("")));
}

fn on_panic(info: &PanicHookInfo) {
    let message = info.payload_as_str().unwrap_or("panic");
    // A collection past the 2 GiB that one wasm32 allocation can hold.
    if message == "capacity overflow" {
        return record(MEMORY, format_args!(""));
    }
    match info.location() {
        Some(at) => record(
            PANIC,
            format_args!("{message} ({}:{})", at.file(), at.line()),
        ),
        None => record(PANIC, format_args!("{message}")),
    }
}

/// Keeps the first cause; what follows on other threads is a consequence.
fn record(kind: u32, text: core::fmt::Arguments) {
    if KIND.compare_exchange(0, WRITING, AcqRel, Relaxed).is_err() {
        return;
    }
    // Only the thread that won the exchange gets here, and only once.
    let mut out = Buffer {
        bytes: unsafe { &mut *core::ptr::addr_of_mut!(TEXT) },
        used: 0,
    };
    let _ = out.write_fmt(text);
    LENGTH.store(out.used, Relaxed);
    KIND.store(kind, Release);
}

/// Zero when nothing was recorded, as after an access outside the memory.
pub fn kind() -> u32 {
    KIND.load(Acquire)
}

/// UTF-8 text, which may end inside a character.
pub fn text() -> (*const u8, usize) {
    (core::ptr::addr_of!(TEXT).cast(), LENGTH.load(Relaxed))
}

/// Text that does not fit is cut off.
struct Buffer<'a> {
    bytes: &'a mut [u8],
    used: usize,
}

impl Write for Buffer<'_> {
    fn write_str(&mut self, text: &str) -> core::fmt::Result {
        let length = text.len().min(self.bytes.len() - self.used);
        self.bytes[self.used..self.used + length].copy_from_slice(&text.as_bytes()[..length]);
        self.used += length;
        Ok(())
    }
}
