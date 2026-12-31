//! Fork-join over helper threads that the host has already started.
//!
//! WebAssembly cannot start threads itself. The host instantiates this module
//! once per Web Worker on one shared memory and calls `helper_main`, which
//! parks here. Every instance has the same function table, so a job can be
//! published as a plain function pointer.
//!
//! The thread that calls `run` takes part in the job and may block, so it must
//! never be the browser's main thread.

use core::sync::atomic::{AtomicU32, AtomicUsize, Ordering::*};

type Job = unsafe fn(*const (), usize);

static EPOCH: AtomicU32 = AtomicU32::new(0);
static HELPERS: AtomicU32 = AtomicU32::new(0);
static RUNNING: AtomicU32 = AtomicU32::new(0);
static JOB: AtomicUsize = AtomicUsize::new(0);
static DATA: AtomicUsize = AtomicUsize::new(0);
static STOP: AtomicU32 = AtomicU32::new(0);
static FAILED: AtomicU32 = AtomicU32::new(0);

const SPINS: u32 = 20_000;

/// Threads available to a job, the caller included.
pub fn threads() -> usize {
    HELPERS.load(Acquire) as usize + 1
}

/// Runs `job(thread_index)` once on every thread and waits for all of them.
pub fn run<F: Fn(usize) + Sync>(job: F) {
    unsafe fn call<F: Fn(usize)>(data: *const (), thread: usize) {
        (*(data as *const F))(thread)
    }
    let helpers = HELPERS.load(Acquire);
    if helpers == 0 {
        job(0);
        return;
    }
    let entry: Job = call::<F>;
    JOB.store(entry as usize, Relaxed);
    DATA.store(&job as *const F as usize, Relaxed);
    RUNNING.store(helpers, Release);
    EPOCH.fetch_add(1, Release);
    notify_all(&EPOCH);
    job(0);
    wait_until(&RUNNING, |running| {
        running == 0 || FAILED.load(Acquire) != 0
    });
    assert!(FAILED.load(Acquire) == 0, "a helper thread stopped");
}

/// Called for a helper that aborted, which would otherwise leave the caller of
/// `run` waiting forever.
pub fn helper_failed() {
    FAILED.store(1, Release);
    // The new value keeps the caller from falling asleep on the old one.
    RUNNING.store(0, Release);
    notify_all(&RUNNING);
}

/// Body of a helper thread. Returns only after `stop`.
pub fn helper_main() {
    let mut seen = EPOCH.load(Acquire);
    let thread = HELPERS.fetch_add(1, AcqRel) as usize + 1;
    loop {
        wait_until(&EPOCH, |epoch| epoch != seen);
        seen = EPOCH.load(Acquire);
        if STOP.load(Acquire) != 0 {
            return;
        }
        let entry = JOB.load(Relaxed);
        let data = DATA.load(Relaxed) as *const ();
        unsafe {
            let job: Job = core::mem::transmute::<usize, Job>(entry);
            job(data, thread);
        }
        if RUNNING.fetch_sub(1, AcqRel) == 1 {
            notify_all(&RUNNING);
        }
    }
}

pub fn stop() {
    STOP.store(1, Release);
    HELPERS.store(0, Release);
    EPOCH.fetch_add(1, Release);
    notify_all(&EPOCH);
}

/// Spins briefly, because panels near the root finish within microseconds of
/// each other, then parks.
pub fn wait_until(cell: &AtomicU32, done: impl Fn(u32) -> bool) {
    let mut spins = 0u32;
    loop {
        let value = cell.load(Acquire);
        if done(value) {
            return;
        }
        spins += 1;
        if spins < SPINS {
            core::hint::spin_loop();
        } else {
            wait(cell, value);
        }
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
fn wait(cell: &AtomicU32, expected: u32) {
    unsafe {
        core::arch::wasm32::memory_atomic_wait32(cell.as_ptr() as *mut i32, expected as i32, -1);
    }
}
#[cfg(all(target_arch = "wasm32", target_feature = "atomics"))]
pub fn notify_all(cell: &AtomicU32) {
    unsafe {
        core::arch::wasm32::memory_atomic_notify(cell.as_ptr() as *mut i32, u32::MAX);
    }
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "atomics")))]
fn wait(_: &AtomicU32, _: u32) {
    #[cfg(not(target_arch = "wasm32"))]
    std::thread::yield_now();
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "atomics")))]
pub fn notify_all(_: &AtomicU32) {}
