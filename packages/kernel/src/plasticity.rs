//! Small-strain von Mises plasticity with isotropic hardening.
//!
//! Strain and stress order is (xx, yy, zz, xy, yz, xz) with engineering shear
//! strains, as in `elements`.

/// Yield stress against equivalent plastic strain: straight lines between the
/// points, constant after the last one. Neither coordinate may decrease.
pub struct Hardening(pub Vec<[f64; 2]>);

impl Hardening {
    /// Yield stress, slope and end of the segment that starts at or contains `strain`.
    fn segment(&self, strain: f64) -> (f64, f64, f64) {
        let next = self.0.partition_point(|point| point[0] <= strain);
        let [start, stress] = self.0[next.max(1) - 1];
        match self.0.get(next) {
            Some([end, hardened]) => {
                let slope = (hardened - stress) / (end - start);
                (stress + slope * (strain - start), slope, *end)
            }
            None => (stress, 0.0, f64::INFINITY),
        }
    }
}

/// Plastic strain at one quadrature point.
#[derive(Clone, Copy, Default)]
pub struct PlasticPoint {
    pub strain: [f64; 6],
    pub equivalent: f64,
}

/// Plastic flow of one step, from which the consistent tangent follows.
struct Flow {
    /// Unit tensor along the deviatoric stress.
    direction: [f64; 6],
    /// Increment of the equivalent plastic strain.
    increment: f64,
    /// Von Mises stress before the return.
    trial: f64,
    hardening: f64,
}

/// Implicit return to the yield surface. `strain` is the mechanical strain,
/// plastic part included. Exact for the piecewise-linear hardening curve.
fn flow(d: &[f64; 36], curve: &Hardening, strain: &[f64; 6], from: &PlasticPoint) -> Option<Flow> {
    let elastic = core::array::from_fn(|index| strain[index] - from.strain[index]);
    let mut deviator = crate::elements::stress(d, &elastic);
    let pressure = (deviator[0] + deviator[1] + deviator[2]) / 3.0;
    for normal in &mut deviator[..3] {
        *normal -= pressure;
    }
    let length = (0..6)
        .map(|index| if index < 3 { 1.0 } else { 2.0 } * deviator[index] * deviator[index])
        .sum::<f64>()
        .sqrt();
    let trial = 1.5f64.sqrt() * length;
    let stiffness = 3.0 * d[21];
    let mut at = from.equivalent;
    let (mut yielding, mut slope, mut end) = curve.segment(at);
    if trial <= yielding {
        return None;
    }
    loop {
        let excess = trial - stiffness * (at - from.equivalent) - yielding;
        let reached = at + excess / (stiffness + slope);
        if reached <= end {
            return Some(Flow {
                direction: deviator.map(|component| component / length),
                increment: reached - from.equivalent,
                trial,
                hardening: slope,
            });
        }
        at = end;
        (yielding, slope, end) = curve.segment(at);
    }
}

/// Plastic strain after the step that ends at `strain`.
pub fn advance(
    d: &[f64; 36],
    curve: &Hardening,
    strain: &[f64; 6],
    from: &PlasticPoint,
) -> PlasticPoint {
    let mut to = *from;
    if let Some(flow) = flow(d, curve, strain, from) {
        to.equivalent += flow.increment;
        let size = 1.5f64.sqrt() * flow.increment;
        for (index, component) in to.strain.iter_mut().enumerate() {
            *component += if index < 3 { 1.0 } else { 2.0 } * size * flow.direction[index];
        }
    }
    to
}

/// Derivative of the stress after the step by the strain, row-major. Symmetric.
pub fn tangent(
    d: &[f64; 36],
    curve: &Hardening,
    strain: &[f64; 6],
    from: &PlasticPoint,
) -> [f64; 36] {
    let Some(flow) = flow(d, curve, strain, from) else {
        return *d;
    };
    let shear = d[21];
    let share = flow.increment / flow.trial;
    let softening = 6.0 * shear * shear * share;
    let along = 6.0 * shear * shear * (share - 1.0 / (3.0 * shear + flow.hardening));
    let mut out = *d;
    for row in 0..6 {
        for column in 0..6 {
            let mut deviatoric = 0.0;
            if row == column {
                deviatoric += if row < 3 { 1.0 } else { 0.5 };
            }
            if row < 3 && column < 3 {
                deviatoric -= 1.0 / 3.0;
            }
            out[6 * row + column] +=
                along * flow.direction[row] * flow.direction[column] - softening * deviatoric;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::elements::{isotropic, stress};

    const YOUNG: f64 = 200e3;

    fn curve() -> Hardening {
        Hardening(vec![[0.0, 250.0], [0.01, 300.0], [0.05, 340.0]])
    }

    fn stress_after(strain: &[f64; 6], from: &PlasticPoint) -> [f64; 6] {
        let d = isotropic(YOUNG, 0.3);
        let to = advance(&d, &curve(), strain, from);
        stress(&d, &core::array::from_fn(|i| strain[i] - to.strain[i]))
    }

    fn von_mises(s: &[f64; 6]) -> f64 {
        let normal = (s[0] - s[1]).powi(2) + (s[1] - s[2]).powi(2) + (s[2] - s[0]).powi(2);
        (0.5 * normal + 3.0 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5])).sqrt()
    }

    #[test]
    fn ends_on_the_hardened_yield_surface_across_segments() {
        let d = isotropic(YOUNG, 0.3);
        for scale in [0.002, 0.01, 0.03, 0.2] {
            let strain = [1.0, -0.4, 0.1, 0.8, -0.3, 0.5].map(|e| e * scale);
            let to = advance(&d, &curve(), &strain, &PlasticPoint::default());
            let reached = von_mises(&stress_after(&strain, &PlasticPoint::default()));
            assert!((reached - curve().segment(to.equivalent).0).abs() < 1e-9 * reached);
            // Plastic flow keeps the volume.
            assert!((to.strain[0] + to.strain[1] + to.strain[2]).abs() < 1e-15);
        }
    }

    #[test]
    fn tangent_is_the_derivative_of_the_stress() {
        let d = isotropic(YOUNG, 0.3);
        let from = advance(
            &d,
            &curve(),
            &[0.004, 0.0, 0.0, 0.001, 0.0, 0.0],
            &PlasticPoint::default(),
        );
        for strain in [
            [0.006, -0.002, 0.001, 0.003, 0.002, -0.001],
            [0.03, -0.01, -0.01, 0.01, 0.0, 0.02],
            [0.0045, -0.001, -0.001, 0.001, 0.0, 0.0],
        ] {
            let exact = tangent(&d, &curve(), &strain, &from);
            for column in 0..6 {
                let step = 1e-8;
                let mut ahead = strain;
                let mut behind = strain;
                ahead[column] += step;
                behind[column] -= step;
                let (ahead, behind) = (stress_after(&ahead, &from), stress_after(&behind, &from));
                for row in 0..6 {
                    let slope = (ahead[row] - behind[row]) / (2.0 * step);
                    assert!((slope - exact[6 * row + column]).abs() < 1e-5 * YOUNG);
                    assert!(
                        (exact[6 * row + column] - exact[6 * column + row]).abs() < 1e-9 * YOUNG
                    );
                }
            }
        }
    }

    #[test]
    fn unloading_is_elastic() {
        let d = isotropic(YOUNG, 0.3);
        let from = advance(
            &d,
            &curve(),
            &[0.01, -0.005, -0.005, 0.0, 0.0, 0.0],
            &PlasticPoint::default(),
        );
        let back = [0.0095, -0.00475, -0.00475, 0.0, 0.0, 0.0];
        assert!(advance(&d, &curve(), &back, &from).equivalent == from.equivalent);
        assert!(tangent(&d, &curve(), &back, &from) == d);
    }
}
