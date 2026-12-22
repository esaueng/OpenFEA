//! The two dense micro-kernels everything else is built from.
//!
//! A row group stores four consecutive matrix rows as `columns` runs of four
//! doubles: entry (row r, column p) sits at `4 * p + r`. That one layout serves
//! as the packed left operand and, read as `columns` rows of four, as the packed
//! right operand, so L never needs repacking for its own factorization.
//!
//! Only fixed-width SIMD is used. Relaxed (fused) multiply-add would be faster
//! but may round differently per CPU, and results must match across browsers.

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;

/// `out[4*j + i] = sum_p a[4*p + i] * b[4*p + j]` for a 4x4 result.
///
/// # Safety
/// `a` and `b` must be valid for `4 * n` reads.
#[inline(always)]
pub unsafe fn gemm4x4(a: *const f64, b: *const f64, n: usize, out: &mut [f64; 16]) {
    #[cfg(target_arch = "wasm32")]
    {
        let zero = f64x2_splat(0.0);
        let mut c = [zero; 8];
        let mut a = a;
        let mut b = b;
        for _ in 0..n {
            let a0 = v128_load(a as *const v128);
            let a1 = v128_load(a.add(2) as *const v128);
            let b0 = v128_load64_splat(b as *const u64);
            c[0] = f64x2_add(c[0], f64x2_mul(a0, b0));
            c[1] = f64x2_add(c[1], f64x2_mul(a1, b0));
            let b1 = v128_load64_splat(b.add(1) as *const u64);
            c[2] = f64x2_add(c[2], f64x2_mul(a0, b1));
            c[3] = f64x2_add(c[3], f64x2_mul(a1, b1));
            let b2 = v128_load64_splat(b.add(2) as *const u64);
            c[4] = f64x2_add(c[4], f64x2_mul(a0, b2));
            c[5] = f64x2_add(c[5], f64x2_mul(a1, b2));
            let b3 = v128_load64_splat(b.add(3) as *const u64);
            c[6] = f64x2_add(c[6], f64x2_mul(a0, b3));
            c[7] = f64x2_add(c[7], f64x2_mul(a1, b3));
            a = a.add(4);
            b = b.add(4);
        }
        for (index, value) in c.iter().enumerate() {
            v128_store(out.as_mut_ptr().add(2 * index) as *mut v128, *value);
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut c = [[0.0f64; 4]; 4];
        for p in 0..n {
            for j in 0..4 {
                let bj = *b.add(4 * p + j);
                for i in 0..4 {
                    c[j][i] += *a.add(4 * p + i) * bj;
                }
            }
        }
        for j in 0..4 {
            for i in 0..4 {
                out[4 * j + i] = c[j][i];
            }
        }
    }
}

/// `x[4*p + q] -= sum_r l[4*p + r] * v[4*r + q]` for `p` in `0..n`.
///
/// # Safety
/// `l` must be valid for `4 * n` reads and `x` for `4 * n` reads and writes.
#[inline(always)]
pub unsafe fn subtract_outer4(l: *const f64, v: &[f64; 16], n: usize, x: *mut f64) {
    #[cfg(target_arch = "wasm32")]
    {
        let vp = v.as_ptr();
        let lo: [v128; 4] = core::array::from_fn(|r| v128_load(vp.add(4 * r) as *const v128));
        let hi: [v128; 4] = core::array::from_fn(|r| v128_load(vp.add(4 * r + 2) as *const v128));
        for p in 0..n {
            let xp = x.add(4 * p);
            let mut x0 = v128_load(xp as *const v128);
            let mut x1 = v128_load(xp.add(2) as *const v128);
            for r in 0..4 {
                let factor = v128_load64_splat(l.add(4 * p + r) as *const u64);
                x0 = f64x2_sub(x0, f64x2_mul(factor, lo[r]));
                x1 = f64x2_sub(x1, f64x2_mul(factor, hi[r]));
            }
            v128_store(xp as *mut v128, x0);
            v128_store(xp.add(2) as *mut v128, x1);
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        for p in 0..n {
            for r in 0..4 {
                let factor = *l.add(4 * p + r);
                for q in 0..4 {
                    *x.add(4 * p + q) -= factor * v[4 * r + q];
                }
            }
        }
    }
}

/// `out[i] = sum_p a[4*p + i] * x[p]`.
///
/// # Safety
/// `a` must be valid for `4 * n` reads and `x` for `n` reads.
#[inline(always)]
pub unsafe fn gemv4(a: *const f64, x: *const f64, n: usize) -> [f64; 4] {
    #[cfg(target_arch = "wasm32")]
    {
        let mut c0 = f64x2_splat(0.0);
        let mut c1 = f64x2_splat(0.0);
        for p in 0..n {
            let xp = v128_load64_splat(x.add(p) as *const u64);
            c0 = f64x2_add(c0, f64x2_mul(v128_load(a.add(4 * p) as *const v128), xp));
            c1 = f64x2_add(
                c1,
                f64x2_mul(v128_load(a.add(4 * p + 2) as *const v128), xp),
            );
        }
        [
            f64x2_extract_lane::<0>(c0),
            f64x2_extract_lane::<1>(c0),
            f64x2_extract_lane::<0>(c1),
            f64x2_extract_lane::<1>(c1),
        ]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut c = [0.0f64; 4];
        for p in 0..n {
            for (i, value) in c.iter_mut().enumerate() {
                *value += *a.add(4 * p + i) * *x.add(p);
            }
        }
        c
    }
}

/// `x[p] -= sum_r l[4*p + r] * v[r]`.
///
/// # Safety
/// `l` must be valid for `4 * n` reads and `x` for `n` reads and writes.
#[inline(always)]
pub unsafe fn subtract_gemv_transposed4(l: *const f64, v: &[f64; 4], n: usize, x: *mut f64) {
    #[cfg(target_arch = "wasm32")]
    {
        let v0 = f64x2(v[0], v[1]);
        let v1 = f64x2(v[2], v[3]);
        for p in 0..n {
            let products = f64x2_add(
                f64x2_mul(v128_load(l.add(4 * p) as *const v128), v0),
                f64x2_mul(v128_load(l.add(4 * p + 2) as *const v128), v1),
            );
            *x.add(p) -= f64x2_extract_lane::<0>(products) + f64x2_extract_lane::<1>(products);
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        for p in 0..n {
            let a = *l.add(4 * p) * v[0] + *l.add(4 * p + 2) * v[2];
            let b = *l.add(4 * p + 1) * v[1] + *l.add(4 * p + 3) * v[3];
            *x.add(p) -= a + b;
        }
    }
}
