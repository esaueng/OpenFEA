//! Takes the place of `getrandom` in this build, and always fails.
//!
//! Remus reads STEP and 3MF in one feature. The ZIP library for 3MF asks for
//! random numbers when it encrypts, and in WebAssembly the real `getrandom`
//! needs functions of the page that only `wasm-bindgen` can provide. This
//! crate reads STEP alone, so nothing here ever encrypts.

/// Random numbers are not available.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error;

impl core::fmt::Display for Error {
    fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        formatter.write_str("random numbers are not available in this build")
    }
}

impl std::error::Error for Error {}

/// Never fills `_destination`.
///
/// # Errors
/// Always.
pub fn fill(_destination: &mut [u8]) -> Result<(), Error> {
    Err(Error)
}

/// Never gives a number.
///
/// # Errors
/// Always.
pub fn u64() -> Result<u64, Error> {
    Err(Error)
}
