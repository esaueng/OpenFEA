//! C ABI used by the TypeScript bindings in `src/index.ts`.
//!
//! Handles are owned boxes. The host fills index and value arrays directly in
//! linear memory through the pointers returned here. Keep `ABI_VERSION` in step
//! with the bindings.

use crate::assembly::{
    add_thermal_load, assemble_geometric, assemble_stiffness, assemble_tangent, quadrature_points,
    update_plastic_strain, Csr, ElementBlock, Fields, InvalidElement,
};
use crate::eigen::{block_lanczos, csr_apply, Operator, Unfinished};
use crate::factor::{CsrView, Factor};
use crate::fault;
use crate::multigrid::{Failure, Finest, Multigrid, Nodes};
use crate::pattern::{check_pattern, InvalidPattern, OneSided};
use crate::plasticity::{Hardening, PlasticPoint};
use crate::pool;
use crate::refine::solve_refined;
use crate::symbolic::{analyze, Symbolic};
use std::alloc::{alloc, dealloc, Layout};

pub const ABI_VERSION: u32 = 4;

pub struct Matrix {
    row_offsets: Vec<u32>,
    columns: Vec<u32>,
    values: Vec<f64>,
}

impl Matrix {
    fn view(&self) -> CsrView<'_> {
        CsrView {
            row_offsets: &self.row_offsets,
            columns: &self.columns,
            values: &self.values,
        }
    }
}

pub struct Ldlt {
    symbolic: Symbolic,
    factor: Option<Factor>,
}

const STATUS_OK: i32 = 0;
const STATUS_OUT_OF_MEMORY: i32 = 1;
const STATUS_STOPPED: i32 = 2;
const STATUS_NOT_FINITE: i32 = 3;
const STATUS_UNSUITABLE: i32 = 4;
const STATUS_MALFORMED: i32 = 5;

fn all_finite(values: &[f64]) -> bool {
    values.iter().all(|value| value.is_finite())
}

fn zeroed<T: Clone + Default>(length: usize) -> Option<Vec<T>> {
    let mut values = Vec::new();
    values.try_reserve_exact(length).ok()?;
    values.resize(length, T::default());
    Some(values)
}

#[no_mangle]
pub extern "C" fn kernel_abi_version() -> u32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn kernel_alloc(bytes: usize) -> *mut u8 {
    unsafe { alloc(Layout::from_size_align_unchecked(bytes.max(16), 16)) }
}

/// # Safety
/// `pointer` must come from `kernel_alloc(bytes)`.
#[no_mangle]
pub unsafe extern "C" fn kernel_free(pointer: *mut u8, bytes: usize) {
    dealloc(
        pointer,
        Layout::from_size_align_unchecked(bytes.max(16), 16),
    );
}

/// Starts recording why this module aborts. One call covers all threads.
#[no_mangle]
pub extern "C" fn fault_watch() {
    fault::watch();
}

/// After a trap: 1 when memory ran out, 2 when a panic was recorded, else 0.
/// Only the `fault_*` functions may still be called then.
#[no_mangle]
pub extern "C" fn fault_kind() -> u32 {
    fault::kind()
}

#[no_mangle]
pub extern "C" fn fault_text() -> *const u8 {
    fault::text().0
}

#[no_mangle]
pub extern "C" fn fault_text_length() -> usize {
    fault::text().1
}

#[no_mangle]
pub extern "C" fn pool_helper_main() {
    pool::helper_main();
}

/// Called on a helper thread whose `pool_helper_main` trapped.
#[no_mangle]
pub extern "C" fn pool_helper_failed() {
    pool::helper_failed();
}

#[no_mangle]
pub extern "C" fn pool_threads() -> usize {
    pool::threads()
}

#[no_mangle]
pub extern "C" fn pool_stop() {
    pool::stop();
}

/// Null when memory runs out.
#[no_mangle]
pub extern "C" fn matrix_new(rows: usize, entries: usize) -> *mut Matrix {
    let build = || {
        Some(Matrix {
            row_offsets: zeroed(rows + 1)?,
            columns: zeroed(entries)?,
            values: zeroed(entries)?,
        })
    };
    build().map_or(core::ptr::null_mut(), |matrix| {
        Box::into_raw(Box::new(matrix))
    })
}

/// # Safety
/// All functions below require live handles from this module.
#[no_mangle]
pub unsafe extern "C" fn matrix_row_offsets(matrix: *mut Matrix) -> *mut u32 {
    (*matrix).row_offsets.as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn matrix_columns(matrix: *mut Matrix) -> *mut u32 {
    (*matrix).columns.as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn matrix_values(matrix: *mut Matrix) -> *mut f64 {
    (*matrix).values.as_mut_ptr()
}

/// Checks the pattern the host has filled in, which every other function relies
/// on. Returns 0, or writes the row and the column at fault and returns 1 for
/// bad row offsets and 2 for a column outside the matrix.
#[no_mangle]
pub unsafe extern "C" fn matrix_check(matrix: *const Matrix, out: *mut u32) -> i32 {
    match check_pattern(&(*matrix).row_offsets, &(*matrix).columns) {
        Ok(()) => 0,
        Err(InvalidPattern::Offsets { row }) => {
            *out = row as u32;
            1
        }
        Err(InvalidPattern::Column { row, column }) => {
            *out = row as u32;
            *out.add(1) = column;
            2
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn matrix_apply(matrix: *const Matrix, x: *const f64, out: *mut f64) {
    let rows = (*matrix).row_offsets.len() - 1;
    csr_apply(
        (*matrix).view(),
        core::slice::from_raw_parts(x, rows),
        core::slice::from_raw_parts_mut(out, rows),
    );
}

#[no_mangle]
pub unsafe extern "C" fn matrix_free(matrix: *mut Matrix) {
    drop(Box::from_raw(matrix));
}

/// Orders and analyses the pattern. `block_of[i]` is the mesh node of unknown
/// `i`, numbered densely from zero. Null when a node is coupled to another that
/// is not coupled back; both are written to `one_sided`.
#[no_mangle]
pub unsafe extern "C" fn ldlt_new(
    matrix: *const Matrix,
    block_of: *const u32,
    block_count: usize,
    one_sided: *mut u32,
) -> *mut Ldlt {
    let matrix = &*matrix;
    let rows = matrix.row_offsets.len() - 1;
    match analyze(
        &matrix.row_offsets,
        &matrix.columns,
        core::slice::from_raw_parts(block_of, rows),
        block_count,
    ) {
        Ok(symbolic) => Box::into_raw(Box::new(Ldlt {
            symbolic,
            factor: None,
        })),
        Err(OneSided { row, column }) => {
            *one_sided = row;
            *one_sided.add(1) = column;
            core::ptr::null_mut()
        }
    }
}

/// Writes: factor bytes, strict factor entries, flops, panel count.
#[no_mangle]
pub unsafe extern "C" fn ldlt_stats(ldlt: *const Ldlt, out: *mut f64) {
    let symbolic = &(*ldlt).symbolic;
    *out = symbolic.stored_values as f64 * 8.0;
    *out.add(1) = symbolic.factor_entries;
    *out.add(2) = symbolic.factor_flops;
    *out.add(3) = symbolic.panels.len() as f64;
}

/// Factors `matrix`, which must have the analysed pattern.
#[no_mangle]
pub unsafe extern "C" fn ldlt_factorize(ldlt: *mut Ldlt, matrix: *const Matrix) -> i32 {
    let ldlt = &mut *ldlt;
    // Only one triangle enters the factor, so a bad value in the other one
    // would leave no trace in it.
    if !all_finite(&(*matrix).values) {
        return STATUS_NOT_FINITE;
    }
    if ldlt.factor.is_none() {
        match Factor::allocate(&ldlt.symbolic) {
            Some(factor) => ldlt.factor = Some(factor),
            None => return STATUS_OUT_OF_MEMORY,
        }
    }
    if let Some(factor) = &mut ldlt.factor {
        if !factor.refactorize(&ldlt.symbolic, (*matrix).view()) {
            return STATUS_STOPPED;
        }
    }
    STATUS_OK
}

/// Writes: negative pivots, perturbed pivots, lowest perturbed unknown (or -1),
/// smallest pivot ratio.
#[no_mangle]
pub unsafe extern "C" fn ldlt_info(ldlt: *const Ldlt, out: *mut f64) {
    let info = (*ldlt).factor.as_ref().expect("factorized").info;
    *out = info.negative_pivots as f64;
    *out.add(1) = info.perturbed_pivots as f64;
    *out.add(2) = if info.first_perturbed == u32::MAX {
        -1.0
    } else {
        info.first_perturbed as f64
    };
    *out.add(3) = info.min_pivot_ratio;
}

/// Solves in place for `count` right-hand sides stored one after another.
#[no_mangle]
pub unsafe extern "C" fn ldlt_solve(ldlt: *const Ldlt, rhs: *mut f64, count: usize) {
    let ldlt = &*ldlt;
    let length = ldlt.symbolic.unknowns * count;
    ldlt.factor.as_ref().expect("factorized").solve_many(
        &ldlt.symbolic,
        core::slice::from_raw_parts_mut(rhs, length),
        count,
    );
}

/// Writes: relative residual, backward error, refinement steps.
#[no_mangle]
pub unsafe extern "C" fn ldlt_solve_refined(
    ldlt: *const Ldlt,
    matrix: *const Matrix,
    b: *const f64,
    x: *mut f64,
    max_steps: u32,
    out: *mut f64,
) {
    let ldlt = &*ldlt;
    let rows = ldlt.symbolic.unknowns;
    let refined = solve_refined(
        &ldlt.symbolic,
        ldlt.factor.as_ref().expect("factorized"),
        (*matrix).view(),
        core::slice::from_raw_parts(b, rows),
        core::slice::from_raw_parts_mut(x, rows),
        max_steps,
    );
    *out = refined.relative_residual;
    *out.add(1) = refined.backward_error;
    *out.add(2) = refined.steps as f64;
}

#[no_mangle]
pub unsafe extern "C" fn ldlt_free(ldlt: *mut Ldlt) {
    drop(Box::from_raw(ldlt));
}

/// Prepares multigrid for `matrix`, which this call consumes. `fields` is 3 for
/// displacements and 1 for a temperature. Unknown `i` is `node * fields + axis`
/// in `unknowns`; `coordinates` holds x, y and z per node and `ends` the two
/// ends of the edge each node is the middle of, or twice `u32::MAX`.
///
/// Null, with the reason in `status`, when it cannot be done.
#[no_mangle]
pub unsafe extern "C" fn multigrid_new(
    matrix: *mut Matrix,
    unknowns: *const u32,
    fields: usize,
    node_count: usize,
    coordinates: *const f64,
    ends: *const u32,
    status: *mut i32,
) -> *mut Multigrid {
    // Freed before the coarse levels are made, which then take its place.
    let matrix = Box::from_raw(matrix);
    let build = || {
        if !all_finite(&matrix.values) {
            return Err(STATUS_NOT_FINITE);
        }
        let nodes = Nodes {
            fields,
            unknowns: core::slice::from_raw_parts(unknowns, matrix.row_offsets.len() - 1),
            coordinates: core::slice::from_raw_parts(coordinates, node_count * 3),
            ends: core::slice::from_raw_parts(ends, node_count * 2),
        };
        let finest = Finest::new(matrix.view(), nodes).map_err(status_of)?;
        drop(matrix);
        Multigrid::new(finest).map_err(status_of)
    };
    match build() {
        Ok(multigrid) => Box::into_raw(Box::new(multigrid)),
        Err(reason) => {
            *status = reason;
            core::ptr::null_mut()
        }
    }
}

fn status_of(failure: Failure) -> i32 {
    match failure {
        Failure::OutOfMemory => STATUS_OUT_OF_MEMORY,
        Failure::Stopped => STATUS_STOPPED,
        Failure::Unsuitable => STATUS_UNSUITABLE,
        Failure::Malformed => STATUS_MALFORMED,
    }
}

/// Writes: levels, smallest pivot ratio of the coarsest one.
#[no_mangle]
pub unsafe extern "C" fn multigrid_info(multigrid: *const Multigrid, out: *mut f64) {
    *out = (*multigrid).depth() as f64;
    *out.add(1) = (*multigrid).min_pivot_ratio();
}

/// Writes: relative residual, backward error, iterations, whether it converged.
#[no_mangle]
pub unsafe extern "C" fn multigrid_solve(
    multigrid: *mut Multigrid,
    b: *const f64,
    x: *mut f64,
    tolerance: f64,
    max_iterations: u32,
    out: *mut f64,
) -> i32 {
    let multigrid = &mut *multigrid;
    let rows = multigrid.unknowns();
    match multigrid.solve(
        core::slice::from_raw_parts(b, rows),
        core::slice::from_raw_parts_mut(x, rows),
        tolerance,
        max_iterations,
    ) {
        Ok(solved) => {
            *out = solved.relative_residual;
            *out.add(1) = solved.backward_error;
            *out.add(2) = solved.iterations as f64;
            *out.add(3) = solved.converged as u32 as f64;
            STATUS_OK
        }
        Err(failure) => status_of(failure),
    }
}

#[no_mangle]
pub unsafe extern "C" fn multigrid_free(multigrid: *mut Multigrid) {
    drop(Box::from_raw(multigrid));
}

/// Largest eigenvalues of `A⁻¹ B`. `B` is `diagonal` when that is not null,
/// else `b_matrix`. The inner product is `B`, or `inner_matrix` when given.
///
/// Writes `wanted` values and residuals, `wanted` vectors, and the basis size
/// to `basis_out`. Returns the number of leading converged pairs, -1 when the
/// host stopped it, -2 when memory runs out and -3 when `B` or the inner
/// product holds a value that is not finite.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn eigen_solve(
    ldlt: *const Ldlt,
    b_matrix: *const Matrix,
    diagonal: *const f64,
    inner_matrix: *const Matrix,
    wanted: usize,
    tolerance: f64,
    max_basis: usize,
    values_out: *mut f64,
    residuals_out: *mut f64,
    vectors_out: *mut f64,
    basis_out: *mut f64,
) -> i32 {
    let ldlt = &*ldlt;
    let rows = ldlt.symbolic.unknowns;
    let b = if diagonal.is_null() {
        Operator::Sparse((*b_matrix).view())
    } else {
        Operator::Diagonal(core::slice::from_raw_parts(diagonal, rows))
    };
    let inner = if inner_matrix.is_null() {
        b
    } else {
        Operator::Sparse((*inner_matrix).view())
    };
    let finite = |operator: Operator| match operator {
        Operator::Diagonal(values) => all_finite(values),
        Operator::Sparse(matrix) => all_finite(matrix.values),
    };
    if !finite(b) || !finite(inner) {
        return -3;
    }
    let result = match block_lanczos(
        &ldlt.symbolic,
        ldlt.factor.as_ref().expect("factorized"),
        b,
        inner,
        wanted,
        tolerance,
        max_basis,
    ) {
        Ok(result) => result,
        Err(Unfinished::Stopped) => return -1,
        Err(Unfinished::OutOfMemory) => return -2,
    };
    for (index, value) in result.values.iter().enumerate() {
        *values_out.add(index) = *value;
        *residuals_out.add(index) = result.residuals[index];
    }
    core::ptr::copy_nonoverlapping(result.vectors.as_ptr(), vectors_out, result.vectors.len());
    *basis_out = result.basis as f64;
    *basis_out.add(1) = result.values.len() as f64;
    result.converged as i32
}

struct OwnedBlock {
    nodes_per_element: usize,
    connectivity: Vec<u32>,
    material: [f64; 36],
    expansion: f64,
    hardening: Option<Hardening>,
}

/// A solid mesh with materials, from which global operators are assembled.
pub struct Solid {
    coordinates: Vec<f64>,
    blocks: Vec<OwnedBlock>,
    invalid_element: i32,
    /// Plastic strain at the start of the load step, and at its current end.
    committed: Vec<PlasticPoint>,
    current: Vec<PlasticPoint>,
}

impl Solid {
    fn blocks(&self) -> Vec<ElementBlock<'_>> {
        self.blocks
            .iter()
            .map(|block| ElementBlock {
                nodes_per_element: block.nodes_per_element,
                connectivity: &block.connectivity,
                material: block.material,
                expansion: block.expansion,
                hardening: block.hardening.as_ref(),
            })
            .collect()
    }

    fn finish(&mut self, result: Result<(), InvalidElement>) -> i32 {
        match result {
            Ok(()) => 0,
            Err(InvalidElement(index)) => {
                self.invalid_element = index as i32;
                1
            }
        }
    }

    fn hand_over(&mut self, result: Result<Csr, InvalidElement>) -> *mut Matrix {
        match result {
            Ok(csr) => Box::into_raw(Box::new(Matrix {
                row_offsets: csr.row_offsets,
                columns: csr.columns,
                values: csr.values,
            })),
            Err(InvalidElement(index)) => {
                self.invalid_element = index as i32;
                core::ptr::null_mut()
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn solid_new(node_count: usize) -> *mut Solid {
    Box::into_raw(Box::new(Solid {
        coordinates: vec![0.0; node_count * 3],
        blocks: Vec::new(),
        invalid_element: -1,
        committed: Vec::new(),
        current: Vec::new(),
    }))
}

#[no_mangle]
pub unsafe extern "C" fn solid_coordinates(solid: *mut Solid) -> *mut f64 {
    (*solid).coordinates.as_mut_ptr()
}

/// Adds a Tet4 or Tet10 block. `material` is a row-major 6x6 elasticity matrix
/// for strains (xx, yy, zz, xy, yz, xz) with engineering shears. Returns the
/// connectivity array for the host to fill.
#[no_mangle]
pub unsafe extern "C" fn solid_add_block(
    solid: *mut Solid,
    nodes_per_element: usize,
    element_count: usize,
    material: *const f64,
    expansion: f64,
) -> *mut u32 {
    let mut d = [0.0; 36];
    d.copy_from_slice(core::slice::from_raw_parts(material, 36));
    let solid = &mut *solid;
    solid.blocks.push(OwnedBlock {
        nodes_per_element,
        connectivity: vec![0; nodes_per_element * element_count],
        material: d,
        expansion,
        hardening: None,
    });
    let last = solid.blocks.len() - 1;
    solid.blocks[last].connectivity.as_mut_ptr()
}

/// Null when an element is inverted; see `solid_invalid_element`.
#[no_mangle]
pub unsafe extern "C" fn solid_stiffness(solid: *mut Solid) -> *mut Matrix {
    let solid = &mut *solid;
    let result = assemble_stiffness(&solid.coordinates, &solid.blocks());
    solid.hand_over(result)
}

/// `temperature_change` holds one value per node, or is null.
#[no_mangle]
pub unsafe extern "C" fn solid_geometric_stiffness(
    solid: *mut Solid,
    displacement: *const f64,
    temperature_change: *const f64,
) -> *mut Matrix {
    let solid = &mut *solid;
    let fields = fields(solid, displacement, temperature_change);
    let result = assemble_geometric(&solid.coordinates, &solid.blocks(), fields);
    solid.hand_over(result)
}

unsafe fn fields<'a>(
    solid: &Solid,
    displacement: *const f64,
    temperature_change: *const f64,
) -> Fields<'a> {
    let unknowns = solid.coordinates.len();
    Fields {
        displacement: core::slice::from_raw_parts(displacement, unknowns),
        temperature_change: (!temperature_change.is_null())
            .then(|| core::slice::from_raw_parts(temperature_change, unknowns / 3)),
    }
}

/// Lets a block yield. `curve` holds `points` pairs of equivalent plastic
/// strain and yield stress. Clears any plastic strain.
#[no_mangle]
pub unsafe extern "C" fn solid_set_hardening(
    solid: *mut Solid,
    block: usize,
    curve: *const f64,
    points: usize,
) {
    let solid = &mut *solid;
    let curve = core::slice::from_raw_parts(curve, points * 2);
    let pairs = curve.chunks_exact(2).map(|pair| [pair[0], pair[1]]);
    solid.blocks[block].hardening = Some(Hardening(pairs.collect()));
    let count = quadrature_points(&solid.blocks());
    solid.committed = vec![PlasticPoint::default(); count];
    solid.current = solid.committed.clone();
}

/// Plastic strain for a load step that ends at the given fields, and the nodal
/// forces it causes added to `load`. Returns 0, or 1 for an inverted element.
#[no_mangle]
pub unsafe extern "C" fn solid_plastic_update(
    solid: *mut Solid,
    displacement: *const f64,
    temperature_change: *const f64,
    load: *mut f64,
) -> i32 {
    let solid = &mut *solid;
    let fields = fields(solid, displacement, temperature_change);
    let load = core::slice::from_raw_parts_mut(load, solid.coordinates.len());
    let mut current = core::mem::take(&mut solid.current);
    let result = update_plastic_strain(
        &solid.coordinates,
        &solid.blocks(),
        fields,
        &solid.committed,
        &mut current,
        load,
    );
    solid.current = current;
    solid.finish(result)
}

/// Stiffness for small changes from the given fields, with the pattern of
/// `solid_stiffness`. Null when an element is inverted.
#[no_mangle]
pub unsafe extern "C" fn solid_plastic_tangent(
    solid: *mut Solid,
    displacement: *const f64,
    temperature_change: *const f64,
) -> *mut Matrix {
    let solid = &mut *solid;
    let state = (
        fields(solid, displacement, temperature_change),
        &solid.committed[..],
    );
    let result = assemble_tangent(&solid.coordinates, &solid.blocks(), Some(state));
    solid.hand_over(result)
}

/// Ends the load step at the last `solid_plastic_update`.
#[no_mangle]
pub unsafe extern "C" fn solid_plastic_commit(solid: *mut Solid) {
    let solid = &mut *solid;
    solid.committed.copy_from_slice(&solid.current);
}

#[no_mangle]
pub unsafe extern "C" fn solid_plastic_points(solid: *const Solid) -> usize {
    (*solid).committed.len()
}

/// Writes the plastic strain of the finished steps: six components and the
/// equivalent strain per quadrature point, element by element.
#[no_mangle]
pub unsafe extern "C" fn solid_plastic_state(solid: *const Solid, out: *mut f64) {
    for (index, point) in (*solid).committed.iter().enumerate() {
        let out = core::slice::from_raw_parts_mut(out.add(index * 7), 7);
        out[..6].copy_from_slice(&point.strain);
        out[6] = point.equivalent;
    }
}

/// Adds the thermal-strain load to `load`. Returns 0, or 1 for an inverted element.
#[no_mangle]
pub unsafe extern "C" fn solid_thermal_load(
    solid: *mut Solid,
    temperature_change: *const f64,
    load: *mut f64,
) -> i32 {
    let solid = &mut *solid;
    let unknowns = solid.coordinates.len();
    let result = add_thermal_load(
        &solid.coordinates,
        &solid.blocks(),
        core::slice::from_raw_parts(temperature_change, unknowns / 3),
        core::slice::from_raw_parts_mut(load, unknowns),
    );
    solid.finish(result)
}

#[no_mangle]
pub unsafe extern "C" fn solid_invalid_element(solid: *const Solid) -> i32 {
    (*solid).invalid_element
}

#[no_mangle]
pub unsafe extern "C" fn solid_free(solid: *mut Solid) {
    drop(Box::from_raw(solid));
}

#[no_mangle]
pub unsafe extern "C" fn matrix_entries(matrix: *const Matrix) -> usize {
    (*matrix).values.len()
}
