//! The calls JavaScript makes. One result at a time, read before the next call.
//!
//! The answer is one block of bytes: the length of a JSON header as `u32`,
//! the header, padding to four bytes, then every array the header names by
//! byte offset and count. All little-endian, as WebAssembly memory is.

use crate::{read_step, Body, Fineness, Limits, Refusal, Surface};
use serde::Serialize;
use std::alloc::{alloc, dealloc, Layout};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Array {
    /// From the first byte after the header's padding.
    offset: usize,
    count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BodyHeader<'a> {
    name: &'a str,
    positions: Array,
    normals: Array,
    indices: Array,
    face_offsets: Array,
    surfaces: &'a [Option<Surface>],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<&'a Refusal>,
    bodies: Vec<BodyHeader<'a>>,
}

fn encode(answer: &Result<Vec<Body>, Refusal>) -> Vec<u8> {
    let mut data: Vec<u8> = Vec::new();
    let floats = |values: &[f32], data: &mut Vec<u8>| {
        let offset = data.len();
        values
            .iter()
            .for_each(|value| data.extend(value.to_le_bytes()));
        Array {
            offset,
            count: values.len(),
        }
    };
    let words = |values: &[u32], data: &mut Vec<u8>| {
        let offset = data.len();
        values
            .iter()
            .for_each(|value| data.extend(value.to_le_bytes()));
        Array {
            offset,
            count: values.len(),
        }
    };
    let header = match answer {
        Err(refusal) => Header {
            refusal: Some(refusal),
            bodies: Vec::new(),
        },
        Ok(bodies) => Header {
            refusal: None,
            bodies: bodies
                .iter()
                .map(|body| BodyHeader {
                    name: &body.name,
                    positions: floats(&body.positions, &mut data),
                    normals: floats(&body.normals, &mut data),
                    indices: words(&body.indices, &mut data),
                    face_offsets: words(&body.face_offsets, &mut data),
                    surfaces: &body.surfaces,
                })
                .collect(),
        },
    };
    let mut header = serde_json::to_vec(&header).unwrap_or_default();
    header.resize(header.len().next_multiple_of(4), b' ');
    let mut out = Vec::with_capacity(4 + header.len() + data.len());
    out.extend((header.len() as u32).to_le_bytes());
    out.extend(header);
    out.extend(data);
    out
}

/// Room for a file of `length` bytes, or null.
#[no_mangle]
pub extern "C" fn cad_alloc(length: usize) -> *mut u8 {
    match Layout::from_size_align(length.max(1), 8) {
        // SAFETY: the layout is not empty.
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Reads the STEP file in `input`, which came from `cad_alloc(length)` and is
/// given back here. Returns the address of a block whose first eight bytes
/// are the address and length of the answer; `cad_free` takes the block.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[cfg_attr(feature = "step", no_mangle)]
pub unsafe extern "C" fn cad_read_step(
    input: *mut u8,
    length: usize,
    chord_ratio: f64,
    angle: f64,
    bodies: usize,
    faces: usize,
    vertices: usize,
    triangles: usize,
) -> *mut [usize; 2] {
    let bytes = std::slice::from_raw_parts(input, length).to_vec();
    dealloc(input, Layout::from_size_align_unchecked(length.max(1), 8));
    let answer = read_step(
        &bytes,
        Fineness { chord_ratio, angle },
        Limits {
            bodies,
            faces,
            vertices,
            triangles,
        },
    );
    let encoded = encode(&answer);
    drop(answer);
    let encoded = Box::leak(encoded.into_boxed_slice());
    Box::into_raw(Box::new([encoded.as_mut_ptr() as usize, encoded.len()]))
}

/// # Safety
/// `block` must come from `cad_read_step` and not have been freed.
#[no_mangle]
pub unsafe extern "C" fn cad_free(block: *mut [usize; 2]) {
    let block = Box::from_raw(block);
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
        block[0] as *mut u8,
        block[1],
    )));
}
