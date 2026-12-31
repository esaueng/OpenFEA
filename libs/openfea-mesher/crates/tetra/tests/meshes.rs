//! Whole meshes: shapes, random hard surfaces, properties and refusals.
#![allow(clippy::unwrap_used, clippy::panic, missing_docs)]

mod support;

use openfea_tetra::math::Point3;
use openfea_tetra::{
    TetMesh, TetraError, TetraOptions, TriangleSurface, tetrahedralize, tetrahedralize_within,
};
use support::check::{check, enclosed, pieces};

fn sized(h: f64) -> TetraOptions {
    TetraOptions {
        target_size: Some(h),
        ..TetraOptions::default()
    }
}

fn mesh(s: &TriangleSurface, options: &TetraOptions) -> TetMesh {
    let m = tetrahedralize(s, options).unwrap();
    check(s, &m).unwrap();
    m
}

fn shape(name: &str) -> (TriangleSurface, f64) {
    let (_, s, h) = support::shapes().into_iter().find(|x| x.0 == name).unwrap();
    (s, h)
}

#[test]
fn every_shape_comes_back_whole() {
    for (name, s, h) in support::shapes() {
        // The largest two are for measuring.
        if name == "box-20" || name == "sphere-coarse-in" {
            continue;
        }
        let m = tetrahedralize(&s, &sized(h)).unwrap_or_else(|e| panic!("{name}: {e}"));
        check(&s, &m).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(
            pieces(&m),
            if name == "two-boxes" { 2 } else { 1 },
            "{name}"
        );
        assert!((m.report.volume - m.report.surface_volume).abs() <= 1e-9 * m.report.volume);
    }
}

#[test]
fn well_shaped_surfaces_give_well_shaped_tets() {
    for name in [
        "box-6",
        "bar",
        "l-shape",
        "sphere",
        "hollow-sphere",
        "cylinder",
        "bored-block",
        "torus",
        "cavity",
        "box-shaken",
        "torus-shaken",
    ] {
        let (s, h) = shape(name);
        let q = mesh(&s, &sized(h)).report.quality;
        assert!(q.min > 0.25, "{name}: {q:?}");
        assert!(q.first_percentile > 0.45, "{name}: {q:?}");
        assert!(q.median > 0.8, "{name}: {q:?}");
    }
}

#[test]
fn volumes_of_known_bodies() {
    let m = mesh(&support::block([2.0, 3.0, 0.5], [4, 6, 1]), &sized(0.5));
    assert!((m.report.volume - 3.0).abs() < 1e-12);
    let m = mesh(&support::l_shape(1.0, 2.0, 3, 6), &sized(0.35));
    assert!((m.report.volume - 6.0).abs() < 1e-12);
    // A cavity takes its volume away.
    let m = mesh(&support::hollow_sphere(1.0, 0.5, 3), &sized(0.2));
    let full = std::f64::consts::TAU * 2.0 / 3.0;
    let ideal = full * (1.0 - 0.125);
    assert!(m.report.volume < ideal && m.report.volume > 0.97 * ideal);
}

#[test]
fn random_hard_surfaces_come_back_whole() {
    // The later seeds once ran for ever or were refused.
    for seed in (0..40).chain([215, 263, 308, 815, 911]) {
        let (name, s) = support::hard(seed);
        let m =
            tetrahedralize(&s, &TetraOptions::default()).unwrap_or_else(|e| panic!("{name}: {e}"));
        check(&s, &m).unwrap_or_else(|e| panic!("{name}: {e}"));
    }
}

#[test]
fn what_rounding_hides_is_refused_by_name() {
    // The body is 10^-9 of its distance from the origin and full of slits.
    let (_, s) = support::hard(631);
    let known = |t: u32| (t as usize) < s.triangles.len();
    match tetrahedralize(&s, &TetraOptions::default()) {
        Ok(m) => check(&s, &m).unwrap(),
        Err(
            TetraError::EdgeNotRecovered { triangle, .. }
            | TetraError::TriangleNotRecovered { triangle }
            | TetraError::HelperPointStuck { triangle, .. },
        ) => assert!(known(triangle)),
        Err(e) => panic!("{e}"),
    }
}

#[test]
fn a_twisted_prism_needs_a_point_inside() {
    // The three-sided prism of Schönhardt has no filling without new points.
    let (s, _) = shape("schoenhardt");
    let m = mesh(&s, &sized(10.0));
    assert!(m.report.recovery_points > 0);
    assert!(m.positions.len() > s.positions.len());
}

#[test]
fn the_same_input_gives_the_same_bytes() {
    for name in ["bored-block", "plate", "schoenhardt-45"] {
        let (s, h) = shape(name);
        let bits = |m: &TetMesh| -> Vec<[u64; 3]> {
            m.positions.iter().map(|p| p.0.map(f64::to_bits)).collect()
        };
        let (a, b) = (mesh(&s, &sized(h)), mesh(&s, &sized(h)));
        assert_eq!(a.tets, b.tets);
        assert_eq!(bits(&a), bits(&b));
    }
}

#[test]
fn sizes_grow_from_the_surface_to_the_target() {
    let s = support::sphere(1.0, 3);
    let count = |h: f64, grading: f64| {
        let options = TetraOptions {
            grading,
            ..sized(h)
        };
        mesh(&s, &options).tets.len()
    };
    assert!(count(0.08, 0.3) > 2 * count(0.15, 0.3));
    assert!(count(1.0, 0.1) > count(1.0, 1.0));
    // Longest edges stay near the target.
    let m = mesh(&s, &sized(0.15));
    let mut long = 0;
    for t in &m.tets {
        for i in 0..4 {
            for j in 0..i {
                let (p, q) = (m.positions[t[i] as usize], m.positions[t[j] as usize]);
                let d = [p.0[0] - q.0[0], p.0[1] - q.0[1], p.0[2] - q.0[2]];
                let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                long += usize::from(l > 0.3);
            }
        }
    }
    assert!(long * 1000 < 6 * m.tets.len(), "{long} long edges");
}

#[test]
fn bars_get_points_inside_and_plates_do_not() {
    // Points that are there only because the edges of the solid are known by
    // the tags of the triangles.
    let extra = |mut s: TriangleSurface| {
        let with = mesh(&s, &sized(1.0)).report.inside_points;
        s.tags.fill(0);
        with - mesh(&s, &sized(1.0)).report.inside_points
    };
    // One element thick both ways: every node is on an edge of the bar.
    let bar = extra(support::block([12.0, 1.0, 1.0], [12, 1, 1]));
    assert!(bar >= 6, "{bar}");
    let plate = extra(support::block([12.0, 12.0, 1.0], [12, 12, 1]));
    assert!(plate <= 4, "{plate}");
}

#[test]
fn work_limits_are_errors() {
    let (s, h) = shape("box-6");
    let options = TetraOptions {
        max_tets: 100,
        ..sized(h)
    };
    assert!(matches!(
        tetrahedralize(&s, &options),
        Err(TetraError::WorkLimit { limit: 100, .. })
    ));
    let (s, h) = shape("schoenhardt");
    let options = TetraOptions {
        max_recovery_points: 0,
        ..sized(h)
    };
    assert!(matches!(
        tetrahedralize(&s, &options),
        Err(TetraError::WorkLimit { limit: 0, .. })
    ));
}

#[test]
fn flat_tets_are_never_returned() {
    // Tets of four corners of one tilted cap, whose volume is rounding.
    for seed in [19, 34, 121, 175] {
        let s = support::rotated(support::star_prism(12, 0.5, 0.2, 1, seed), seed);
        match tetrahedralize(&s, &TetraOptions::default()) {
            Err(TetraError::Verification { check }) => {
                assert_eq!(check, "no flat tetrahedron", "{seed}");
            }
            other => panic!("{seed}: {:?}", other.map(|m| m.report)),
        }
    }
    // Here another attempt makes a mesh without them.
    let (_, s) = support::hard(5359);
    let m = mesh(&s, &TetraOptions::default());
    assert_eq!(m.report.attempts, 2);
    assert!(m.report.quality.min > 0.05, "{:?}", m.report.quality);
}

#[test]
fn a_surface_that_cannot_be_recovered_is_given_up() {
    // The number of steps is the same everywhere, so this needs no clock.
    let s = support::rotated(support::star_prism(12, 0.5, 0.2, 1, 223), 223);
    match tetrahedralize(&s, &TetraOptions::default()) {
        Err(TetraError::RecoveryTooLong { steps }) => {
            assert_eq!(steps, 20_000_000 + 5_000 * 44);
        }
        other => panic!("{:?}", other.map(|m| m.report)),
    }
}

/// All attempts share the steps, and every flip tried is one of them. Both
/// keep a hopeless surface from taking minutes.
#[test]
fn every_attempt_and_every_flip_is_counted() {
    let report = mesh(&support::hard(5359).1, &TetraOptions::default()).report;
    assert_eq!(report.attempts, 2);
    // 337,691 when this was written; 99,083 for the second attempt alone, and
    // at most 285,651 without one of the two charges for flips.
    let steps = report.recovery_steps;
    assert!((300_000..400_000).contains(&steps), "{steps}");
}

#[test]
fn a_long_bar_is_meshed() {
    for (sides, rings, step) in [(12, 700, 0.5), (4, 2000, 1.4)] {
        let s = support::bar(sides, rings, step);
        let m = mesh(&s, &TetraOptions::default());
        assert!(m.report.quality.min > 0.3, "{:?}", m.report.quality);
    }
}

#[test]
fn wrong_options_are_errors() {
    let (s, _) = shape("tetra");
    for h in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(
            tetrahedralize(&s, &sized(h)),
            Err(TetraError::InvalidOption {
                name: "target_size"
            })
        );
    }
    for grading in [0.0, -0.5, 1.5, f64::NAN] {
        let options = TetraOptions {
            grading,
            ..TetraOptions::default()
        };
        assert_eq!(
            tetrahedralize(&s, &options),
            Err(TetraError::InvalidOption { name: "grading" })
        );
    }
}

/// The error for a changed unit box.
fn refusal(change: impl FnOnce(&mut TriangleSurface)) -> TetraError {
    let mut s = support::block([1.0; 3], [2; 3]);
    change(&mut s);
    tetrahedralize(&s, &TetraOptions::default()).unwrap_err()
}

#[test]
fn wrong_surfaces_are_errors() {
    use TetraError as E;
    assert_eq!(
        tetrahedralize(&TriangleSurface::default(), &TetraOptions::default()),
        Err(E::EmptySurface)
    );
    assert!(matches!(
        refusal(|s| {
            s.tags.pop();
        }),
        E::TagCount { .. }
    ));
    assert_eq!(
        refusal(|s| s.positions[3] = Point3::new(f64::NAN, 0.0, 0.0)),
        E::NonFinitePosition { vertex: 3 }
    );
    assert!(matches!(
        refusal(|s| s.triangles[5][1] = 999),
        E::IndexOutOfRange {
            triangle: 5,
            vertex: 999
        }
    ));
    assert_eq!(
        refusal(|s| s.positions.push(Point3::new(0.5, 0.5, 0.5))),
        E::UnusedPosition { vertex: 26 }
    );
    assert!(matches!(
        refusal(|s| {
            s.triangles.remove(7);
            s.tags.remove(7);
        }),
        E::OpenEdge { .. }
    ));
    assert!(matches!(
        refusal(|s| s.triangles[7].swap(0, 1)),
        E::NonManifoldEdge { triangle: 7.., .. }
    ));
    assert!(matches!(
        refusal(|s| s.triangles[7][2] = s.triangles[7][1]),
        E::DegenerateTriangle { triangle: 7 }
    ));
}

#[test]
fn an_inside_out_shell_is_an_error() {
    let error = refusal(|s| {
        for t in &mut s.triangles {
            t.swap(1, 2);
        }
    });
    assert!(matches!(error, TetraError::WrongOrientation { .. }));
    // A body inside a body, both facing out.
    let mut b = support::Builder::default();
    support::add_block(&mut b, [0.0; 3], [3.0; 3], [3; 3]);
    support::add_block(&mut b, [1.0; 3], [1.0; 3], [1; 3]);
    assert!(matches!(
        tetrahedralize(&b.surface, &TetraOptions::default()),
        Err(TetraError::WrongOrientation { .. })
    ));
}

#[test]
fn coinciding_positions_are_an_error() {
    // Two boxes that share a corner position under two indices.
    let mut s = support::block([1.0; 3], [1; 3]);
    let other = support::stretched(support::block([1.0; 3], [1; 3]), [1.0; 3], [1.0; 3]);
    let n = s.positions.len() as u32;
    s.positions.extend(&other.positions);
    s.triangles
        .extend(other.triangles.iter().map(|t| t.map(|v| v + n)));
    s.tags.extend(&other.tags);
    assert!(matches!(
        tetrahedralize(&s, &TetraOptions::default()),
        Err(TetraError::DuplicatePosition { .. })
    ));
}

#[test]
fn surfaces_that_cut_themselves_are_errors() {
    let pair = |to: [f64; 3]| {
        let mut b = support::Builder::default();
        support::add_block(&mut b, [0.0; 3], [1.0; 3], [2; 3]);
        support::add_block(&mut b, to, [1.0; 3], [2; 3]);
        tetrahedralize(&b.surface, &TetraOptions::default()).unwrap_err()
    };
    for to in [[0.3, 0.4, 0.7], [0.3, 0.25, 1.0], [1.0, 0.1, 0.2]] {
        let error = pair(to);
        assert!(
            matches!(
                error,
                TetraError::SelfIntersection { .. } | TetraError::VertexOnTriangle { .. }
            ),
            "{to:?}: {error}"
        );
    }
}

/// Calls `test` with numbers in 0..1 that are the same on every run.
fn for_random_cases<const N: usize>(cases: u64, test: impl Fn(u64, [f64; N])) {
    for case in 0..cases {
        let seed = |i: usize| 1_000 * case + i as u64;
        test(
            case,
            std::array::from_fn(|i| 0.5 + 0.5 * support::noise(seed(i))),
        );
    }
}

/// Any star-shaped body, whatever its place, scale and vertex order.
#[test]
fn star_shaped_bodies_come_back_whole() {
    for_random_cases(48, |case, [seed, low, power, far, order]| {
        let seed = (seed * 1e6) as u64;
        let far = far * 20.0 - 10.0;
        let k = 10_f64.powf(power * 6.0 - 3.0);
        let mut s = support::stretched(
            support::spiky(2, low * 0.7 + 0.2, seed),
            [k; 3],
            [far * k, -far * k, 0.3 * far * k],
        );
        // Another numbering of the positions.
        let n = s.positions.len();
        let step = (order * n as f64) as usize;
        let place: Vec<usize> = (0..n).map(|i| (i + step) % n).collect();
        let mut positions = s.positions.clone();
        for (i, &p) in place.iter().enumerate() {
            positions[p] = s.positions[i];
        }
        s.positions = positions;
        for t in &mut s.triangles {
            *t = t.map(|v| place[v as usize] as u32);
        }
        for (i, tag) in s.tags.iter_mut().enumerate() {
            *tag = (i % 7) as u32;
        }
        let m = tetrahedralize(&s, &TetraOptions::default())
            .unwrap_or_else(|error| panic!("case {case}: {error}"));
        assert_eq!(check(&s, &m), Ok(()), "case {case}");
        assert!(
            (m.report.volume - enclosed(&s)).abs() < 1e-8 * m.report.volume,
            "case {case}"
        );
    });
}

/// A shaken lattice surface has many nearly coplanar and nearly cospherical
/// points.
#[test]
fn shaken_boxes_come_back_whole() {
    for_random_cases(48, |case, [seed, power, n]| {
        let s = support::shaken(
            support::block([1.0; 3], [1 + (n * 4.0) as usize; 3]),
            10_f64.powf(power * 15.5 - 17.0),
            (seed * 1e6) as u64,
        );
        let m = tetrahedralize(&s, &TetraOptions::default())
            .unwrap_or_else(|error| panic!("case {case}: {error}"));
        assert_eq!(check(&s, &m), Ok(()), "case {case}");
    });
}

/// Middle and longest edge of each tet.
fn tets(m: &TetMesh) -> impl Iterator<Item = (Point3, f64)> + '_ {
    m.tets.iter().map(|t| {
        let p = t.map(|v| m.positions[v as usize]);
        let middle = p[0] + ((p[1] - p[0]) + (p[2] - p[0]) + (p[3] - p[0])) * 0.25;
        let edges = [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)];
        let longest = edges.map(|(i, j)| (p[j] - p[i]).length());
        (middle, longest.into_iter().fold(0.0, f64::max))
    })
}

/// The corners of this octahedron are all on its surface and far apart, and what
/// they want is fulfilled by four tets around an edge of 2 through the middle.
#[test]
fn a_largest_edge_holds_where_all_corners_are_on_a_coarse_surface() {
    let positions = [
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, 0.0, -1.0],
    ];
    let around = (0..4).flat_map(|i| {
        let j = (i + 1) % 4;
        [[i, j, 4], [j, i, 5]]
    });
    let surface = TriangleSurface {
        positions: positions.map(Point3).to_vec(),
        triangles: around.collect(),
        tags: vec![0; 8],
    };
    let options = TetraOptions::default();
    assert_eq!(mesh(&surface, &options).tets.len(), 4);

    let small = tetrahedralize_within(&surface, &options, &|_| 0.1).unwrap();
    check(&surface, &small).unwrap();
    // A regular one of this size has a volume of 0.00012.
    assert!(small.tets.len() > 5_000, "{}", small.tets.len());
    // The longest edges near the middle for the size there: that of all, and
    // the one that 99% do not reach. A few get longer where a flat tet between
    // the coarse triangles gets better by it.
    let longest = |mesh: &TetMesh, near: f64, size: &dyn Fn(Point3) -> f64| {
        let near = |p: Point3| p.0.map(f64::abs).iter().sum::<f64>() < near;
        let inside = tets(mesh).filter(|(p, _)| near(*p));
        let mut all: Vec<f64> = inside.map(|(p, edge)| edge / size(p)).collect();
        all.sort_by(f64::total_cmp);
        [all[all.len() * 99 / 100], all[all.len() - 1]]
    };
    let [most, all] = longest(&small, 0.6, &|_| 0.1);
    assert!(most > 1.0 && most < 2.5 && all < 4.0, "{most} {all}");

    // Small in the middle only, where no corner is.
    let middle = |p: Point3| 0.1 + 0.5 * (p - Point3([0.0; 3])).length();
    let graded = tetrahedralize_within(&surface, &options, &middle).unwrap();
    check(&surface, &graded).unwrap();
    let [most, all] = longest(&graded, 0.3, &middle);
    assert!(most > 1.0 && most < 2.5 && all < 4.0, "{most} {all}");
}
