//! Small vector helpers.
//!
//! Plain arithmetic only (no fused multiply-add, no transcendental calls), so
//! a mesh has the same bytes on every target.

use crate::math::Point3;

/// Plain coordinates of a point or direction.
pub type V3 = [f64; 3];

/// Coordinates of a point.
#[inline]
pub const fn xyz(p: Point3) -> V3 {
    p.0
}

/// Point of plain coordinates.
#[inline]
pub const fn point(v: V3) -> Point3 {
    Point3(v)
}

#[inline]
pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

#[inline]
pub fn scale(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

/// `a + s b`.
#[inline]
pub fn axpy(a: V3, s: f64, b: V3) -> V3 {
    [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]]
}

#[inline]
pub fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
pub fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
pub fn norm2(a: V3) -> f64 {
    dot(a, a)
}

#[inline]
pub fn norm(a: V3) -> f64 {
    norm2(a).sqrt()
}

/// Unit vector along `a`, or zero when `a` has no usable length.
#[inline]
pub fn unit(a: V3) -> V3 {
    let l = norm(a);
    if l > 0.0 && l.is_finite() {
        scale(a, 1.0 / l)
    } else {
        [0.0; 3]
    }
}

/// Six times the signed volume of `(a, b, c, d)` in floating point: positive
/// when `d` is on the side the counter-clockwise normal of `(a, b, c)` points
/// to. The sign convention of [`orient3d`](crate::math::orient3d), without its
/// guarantee.
#[inline]
pub fn volume6(a: V3, b: V3, c: V3, d: V3) -> f64 {
    dot(cross(sub(b, a), sub(c, a)), sub(d, a))
}

/// Deterministic generator (SplitMix64) for tie-breaking and trial order.
#[derive(Debug, Clone)]
pub struct Rng(u64);

impl Rng {
    pub const fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub const fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// A value below `n` (`n > 0`).
    pub const fn below(&mut self, n: usize) -> usize {
        ((self.next() >> 32) as usize) % n
    }
}
