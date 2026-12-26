//! Points, exact predicates and hash maps, so that nothing here needs a
//! geometry kernel.
//!
//! The vector arithmetic and the hash follow `remus-math` (Apache-2.0,
//! Modified for Remus by Esau Engineering), so that the same input gives the
//! same bytes as with that crate. The predicates are those of the `robust`
//! crate, which `remus-math` wraps as well: Shewchuk's adaptive arithmetic
//! ("Adaptive precision floating-point arithmetic and fast robust geometric
//! predicates", 1997), whose signs are exact.

use std::hash::{BuildHasherDefault, Hasher};
use std::ops::{Add, AddAssign, Mul, Neg, Sub};

/// A place in space.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point3(pub [f64; 3]);

/// A direction or a distance in space.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec3(pub [f64; 3]);

impl Point3 {
    /// The point at these coordinates.
    #[must_use]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self([x, y, z])
    }
}

impl Vec3 {
    /// The vector with these components.
    #[must_use]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self([x, y, z])
    }

    /// Scalar product, with one rounding per fused step.
    #[inline]
    #[must_use]
    pub fn dot(self, other: Self) -> f64 {
        let ([x, y, z], [a, b, c]) = (self.0, other.0);
        x.mul_add(a, y.mul_add(b, z * c))
    }

    /// Vector product, with one rounding per fused step.
    #[inline]
    #[must_use]
    pub fn cross(self, other: Self) -> Self {
        let ([x, y, z], [a, b, c]) = (self.0, other.0);
        Self([
            y.mul_add(c, -(z * b)),
            z.mul_add(a, -(x * c)),
            x.mul_add(b, -(y * a)),
        ])
    }

    /// Square of the length.
    #[inline]
    #[must_use]
    pub fn length_squared(self) -> f64 {
        let [x, y, z] = self.0;
        z.mul_add(z, y.mul_add(y, x * x))
    }

    /// Length.
    #[inline]
    #[must_use]
    pub fn length(self) -> f64 {
        self.length_squared().sqrt()
    }

    /// The same direction with length one, or `None` without a direction.
    #[must_use]
    pub fn normalize(self) -> Option<Self> {
        let length = self.length();
        (length.is_finite() && length >= f64::MIN_POSITIVE).then(|| self * (1.0 / length))
    }
}

macro_rules! componentwise {
    ($trait:ident, $method:ident, $op:tt, $left:ident, $right:ident, $out:ident) => {
        impl $trait<$right> for $left {
            type Output = $out;

            #[inline]
            fn $method(self, other: $right) -> $out {
                let ([x, y, z], [a, b, c]) = (self.0, other.0);
                $out([x $op a, y $op b, z $op c])
            }
        }
    };
}
componentwise!(Add, add, +, Point3, Vec3, Point3);
componentwise!(Sub, sub, -, Point3, Vec3, Point3);
componentwise!(Sub, sub, -, Point3, Point3, Vec3);
componentwise!(Add, add, +, Vec3, Vec3, Vec3);
componentwise!(Sub, sub, -, Vec3, Vec3, Vec3);

impl AddAssign for Vec3 {
    #[inline]
    fn add_assign(&mut self, other: Self) {
        *self = *self + other;
    }
}

impl Mul<f64> for Vec3 {
    type Output = Self;

    #[inline]
    fn mul(self, by: f64) -> Self {
        Self(self.0.map(|c| c * by))
    }
}

impl Neg for Vec3 {
    type Output = Self;

    #[inline]
    fn neg(self) -> Self {
        Self(self.0.map(|c| -c))
    }
}

const fn exact([x, y, z]: [f64; 3]) -> robust::Coord3D<f64> {
    robust::Coord3D { x, y, z }
}

/// Twice the area of `(a, b, c)`, positive when they turn counter-clockwise.
/// The sign is exact.
#[inline]
#[must_use]
pub fn orient2d(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let [a, b, c] = [a, b, c].map(|[x, y]| robust::Coord { x, y });
    robust::orient2d(a, b, c)
}

/// Six times the volume of `(a, b, c, d)`, positive when `d` is on the side
/// that the counter-clockwise normal of `(a, b, c)` points to: the order of
/// the corners of a tetrahedron. The sign is exact.
#[inline]
#[must_use]
pub fn orient3d(a: Point3, b: Point3, c: Point3, d: Point3) -> f64 {
    // `robust` counts the other side as positive, hence the swap.
    robust::orient3d(exact(b.0), exact(a.0), exact(c.0), exact(d.0))
}

/// Positive when `e` is inside the sphere through the corners of the
/// tetrahedron `t`, which has to be positive for [`orient3d`]. The sign is
/// exact.
#[inline]
#[must_use]
pub fn insphere(t: [Point3; 4], e: Point3) -> f64 {
    let [a, b, c, d] = t.map(|p| exact(p.0));
    robust::insphere(b, a, c, d, exact(e.0))
}

/// Folds in a word at a time. The seed is fixed, so a map has the same order
/// on every run; no result here depends on that order. Not for keys that
/// somebody could choose to collide.
#[derive(Debug, Clone, Default)]
pub struct WordHasher(u64);

impl Hasher for WordHasher {
    fn finish(&self) -> u64 {
        // The last step of MurmurHash3, for the high bits the map reads.
        let mut h = self.0;
        h ^= h >> 33;
        h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
        h ^= h >> 33;
        h = h.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
        h ^ (h >> 33)
    }

    fn write(&mut self, bytes: &[u8]) {
        for chunk in bytes.chunks(8) {
            let mut word = [0_u8; 8];
            word[..chunk.len()].copy_from_slice(chunk);
            self.write_u64(u64::from_le_bytes(word));
        }
    }

    fn write_u32(&mut self, value: u32) {
        self.write_u64(u64::from(value));
    }

    fn write_u64(&mut self, value: u64) {
        self.0 = (self.0.rotate_left(5) ^ value).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn write_usize(&mut self, value: usize) {
        self.write_u64(value as u64);
    }
}

/// A map with the same order on every run.
pub type HashMap<K, V> = std::collections::HashMap<K, V, BuildHasherDefault<WordHasher>>;

/// A set with the same order on every run.
pub type HashSet<K> = std::collections::HashSet<K, BuildHasherDefault<WordHasher>>;

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::float_cmp)]
    use super::*;

    #[test]
    fn vectors_follow_the_right_hand_rule() {
        let (x, y) = (Vec3::new(2.0, 0.0, 0.0), Vec3::new(0.0, 3.0, 0.0));
        assert_eq!(x.cross(y), Vec3::new(0.0, 0.0, 6.0));
        assert_eq!((x + y).dot(x - y), -5.0);
        assert_eq!(Vec3::new(2.0, 3.0, 6.0).length(), 7.0);
        assert_eq!((-y).normalize(), Some(Vec3::new(0.0, -1.0, 0.0)));
        assert_eq!((x - x).normalize(), None);
        assert_eq!(Vec3::new(f64::INFINITY, 0.0, 0.0).normalize(), None);
    }

    /// Coordinates whose determinants vanish or are far below what rounding
    /// leaves of them.
    #[test]
    fn signs_are_exact() {
        let e = f64::EPSILON;
        let line = |t: f64| [0.1 * t, 0.1 * t];
        assert_eq!(orient2d(line(1.0), line(2.0), line(4.0)), 0.0);
        let mut up = line(4.0);
        up[1] *= 1.0 + e;
        assert!(orient2d(line(1.0), line(2.0), up) > 0.0);

        let p = |x: f64, y: f64, z: f64| Point3::new(0.1 * x, 0.1 * y, 0.1 * z);
        let (a, b, c) = (p(1.0, 0.0, 0.0), p(0.0, 1.0, 0.0), p(4.0, 4.0, 0.0));
        let flat = p(2.0, 2.0, 0.0);
        assert_eq!(orient3d(a, b, c, flat), 0.0);
        for lift in [1e-300, 1e-30, 1.0] {
            let above = Point3::new(flat.0[0], flat.0[1], lift);
            let below = Point3::new(flat.0[0], flat.0[1], -lift);
            // (a, b, c) turns clockwise seen from above.
            assert!(orient3d(a, b, c, above) < 0.0 && orient3d(a, b, c, below) > 0.0);
        }

        // Corners of a cube are on one sphere, wherever the cube is.
        let k = |x: u8, y: u8, z: u8| Point3([x, y, z].map(|c| 1e6 + f64::from(c)));
        let tet = [k(0, 0, 0), k(1, 0, 0), k(0, 1, 0), k(0, 0, 1)];
        assert!(orient3d(tet[0], tet[1], tet[2], tet[3]) > 0.0);
        let [a, b, c, d] = tet.map(|p| p.0);
        assert_eq!(crate::geom::volume6(a, b, c, d), 1.0);
        let mut far = k(1, 1, 1);
        assert_eq!(insphere(tet, far), 0.0);
        far.0[0] -= 1e6 * e;
        assert!(insphere(tet, far) > 0.0);
        far.0[0] += 4e6 * e;
        assert!(insphere(tet, far) < 0.0);
    }

    #[test]
    fn keys_do_not_collide_in_a_grid() {
        let mut map: HashMap<(u32, u32), u32> = HashMap::default();
        for x in 0..200 {
            for y in 0..200 {
                map.insert((x, y), 200 * x + y);
            }
        }
        assert!((0..200).all(|x| (0..200).all(|y| map[&(x, y)] == 200 * x + y)));
        let hash = |key: (u32, u32)| {
            use std::hash::{BuildHasher, BuildHasherDefault};
            BuildHasherDefault::<WordHasher>::default().hash_one(key)
        };
        assert_ne!(hash((1, 2)), hash((2, 1)));
        assert_eq!(hash((1, 2)), hash((1, 2)));
    }
}
