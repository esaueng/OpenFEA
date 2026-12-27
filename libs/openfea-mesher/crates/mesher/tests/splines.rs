//! Parts with spline edges and faces, where the closest point is searched for
//! and a search can end in the wrong place.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::f64::consts::FRAC_PI_2;

use openfea_mesher::carrier::EdgeCarrier;
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    MeshError, MeshOptions, QuadraticMesh, SolidMesh, SurfaceDefect, mesh_quadratic, mesh_surface,
};
use openfea_tetra::math::{Point3, Vec3};
use remus_io::step::read_step;
use remus_math::mat::Mat4;
use remus_math::nurbs::curve::NurbsCurve;
use remus_math::nurbs::surface::NurbsSurface;
use remus_math::vec::{Point3 as KernelPoint, Vec3 as KernelVec};
use remus_operations::extrude::extrude_preserving_curves;
use remus_operations::primitives::{make_box, make_sphere};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::builder::make_planar_face_from_wire;
use remus_topology::edge::{Edge, EdgeCurve};
use remus_topology::explorer::solid_faces;
use remus_topology::face::FaceSurface;
use remus_topology::solid::SolidId;
use remus_topology::vertex::Vertex;
use remus_topology::wire::{OrientedEdge, Wire};

/// The area inside `curve` and the straight lines through `corners`, which
/// start at its end and lead back to its start, pulled up by `height`.
fn pulled(topo: &mut Topology, curve: NurbsCurve, corners: &[[f64; 2]], height: f64) -> SolidId {
    let (start, end) = curve.domain();
    let mut places = vec![curve.evaluate(start), curve.evaluate(end)];
    let between = &corners[1..corners.len() - 1];
    places.extend(between.iter().map(|c| KernelPoint::new(c[0], c[1], 0.0)));
    let vertices: Vec<_> = places
        .iter()
        .map(|&p| topo.add_vertex(Vertex::new(p, 1e-7)))
        .collect();
    let n = vertices.len();
    let edges = (0..n)
        .map(|i| {
            let (shape, range) = if i == 0 {
                (EdgeCurve::NurbsCurve(curve.clone()), (start, end))
            } else {
                (EdgeCurve::Line, (0.0, 1.0))
            };
            let mut edge = Edge::new(vertices[i], vertices[(i + 1) % n], shape);
            edge.set_trim(Some(range));
            OrientedEdge::new(topo.add_edge(edge), true)
        })
        .collect();
    let wire = topo.add_wire(Wire::new(edges, true).unwrap());
    let face = make_planar_face_from_wire(topo, wire).unwrap();
    extrude_preserving_curves(topo, face, KernelVec::new(0.0, 0.0, 1.0), height).unwrap()
}

/// Two quarter-like arcs of a circle as control points with weights.
fn arc(centre: [f64; 2], radius: f64, from: f64, to: f64, out: &mut Vec<([f64; 2], f64)>) {
    let half = (to - from) / 2.0;
    let weight = (half / 2.0).cos();
    let at = |angle: f64, r: f64| [centre[0] + r * angle.cos(), centre[1] + r * angle.sin()];
    if out.is_empty() {
        out.push((at(from, radius), 1.0));
    }
    for start in [from, from + half] {
        out.push((at(start + half / 2.0, radius / weight), weight));
        out.push((at(start + half, radius), 1.0));
    }
}

fn spline(degree: usize, knots: Vec<f64>, points: &[([f64; 2], f64)]) -> NurbsCurve {
    let places = points
        .iter()
        .map(|p| KernelPoint::new(p.0[0], p.0[1], 0.0))
        .collect();
    NurbsCurve::new(degree, knots, places, points.iter().map(|p| p.1).collect()).unwrap()
}

/// A block with a slot of radius 100 and width `gap` cut into it, whose two
/// walls and round end are one spline face.
fn slotted(topo: &mut Topology, gap: f64) -> SolidId {
    let end = 0.9;
    let mut points = Vec::new();
    arc([0.0, 0.0], 100.0 + gap, FRAC_PI_2, end, &mut points);
    let middle = 100.0 + gap / 2.0;
    let centre = [middle * f64::cos(end), middle * f64::sin(end)];
    arc(centre, gap / 2.0, end, end - 2.0 * FRAC_PI_2, &mut points);
    arc([0.0, 0.0], 100.0, end, FRAC_PI_2, &mut points);
    let mut knots = vec![0.0];
    for k in [0.0, 1.0, 2.0, 2.05, 2.1, 3.1, 4.1] {
        knots.extend([k, k]);
    }
    knots.push(4.1);
    let (high, low) = ([0.0, 100.0 + gap], [0.0, 100.0]);
    let corners = [
        low,
        [0.0, 60.0],
        [130.0, 60.0],
        [130.0, 140.0],
        [0.0, 140.0],
        high,
    ];
    pulled(topo, spline(2, knots, &points), &corners, 30.0)
}

fn quadratic(part: &RemusSolid<'_>, size: f64) -> (Vec<[u32; 3]>, SurfaceParts) {
    let (mesh, ten): (SolidMesh<'_>, QuadraticMesh) =
        mesh_quadratic(part, &MeshOptions::new(size)).unwrap();
    let surface = SurfaceParts {
        positions: ten.positions,
        middles: mesh
            .surface
            .middles
            .iter()
            .map(|(&(a, b), &m)| ([a, b], m))
            .collect(),
    };
    (mesh.surface.triangles, surface)
}

struct SurfaceParts {
    positions: Vec<Point3>,
    middles: Vec<([u32; 2], Point3)>,
}

#[test]
fn middle_nodes_near_a_pole_are_the_closest_points() {
    let mut topo = Topology::new();
    let solid = make_sphere(&mut topo, 10.0, 16).unwrap();
    transform_solid(&mut topo, solid, &Mat4::scale(1.0, 1.0, 1.5)).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    for size in [2.2, 3.0, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 8.0, 10.0] {
        let (_, m) = quadratic(&part, size);
        for ([a, b], middle) in m.middles {
            let (p, q) = (m.positions[a as usize], m.positions[b as usize]);
            let [x, y, z] = middle.0;
            let on = (x * x + y * y) / 100.0 + z * z / 225.0;
            assert!((on - 1.0).abs() < 1e-9, "size {size}: {middle:?}");
            // The way from halfway between the ends is square to the
            // ellipsoid.
            let up = Vec3([x / 100.0, y / 100.0, z / 225.0]).normalize().unwrap();
            let way = middle - (p + (q - p) * 0.5);
            let aside = (way - up * up.dot(way)).length() / (q - p).length();
            assert!(aside < 0.03, "size {size}: {aside} at {middle:?}");
        }
    }
}

#[test]
fn middle_nodes_stay_on_their_side_of_a_slot() {
    for (gap, size) in [
        (0.5, 15.0),
        (0.5, 20.0),
        (1.0, 15.0),
        (1.0, 20.0),
        (1.0, 30.0),
    ] {
        let mut topo = Topology::new();
        let solid = slotted(&mut topo, gap);
        let part = RemusSolid::new(&topo, solid).unwrap();
        let (_, m) = quadratic(&part, size);
        // One wall, the other, or none.
        let wall = |p: Point3| {
            let off = p.0[0].hypot(p.0[1]) - 100.0;
            [0.0, gap].iter().position(|w| (off - w).abs() < 1e-6)
        };
        let mut seen = 0;
        for ([a, b], middle) in m.middles {
            let ends = [a, b].map(|v| wall(m.positions[v as usize]));
            if ends[0].is_some() && ends[0] == ends[1] {
                assert_eq!(wall(middle), ends[0], "gap {gap} size {size}: {middle:?}");
                seen += 1;
            }
        }
        assert!(seen > 100);
    }
}

#[test]
fn a_middle_node_in_the_wrong_place_is_refused() {
    let mut topo = Topology::new();
    let solid = slotted(&mut topo, 1.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let mut mesh = mesh_surface(&part, &MeshOptions::new(20.0)).unwrap();
    let on_wall = |p: Point3| {
        let [x, y, z] = p.0;
        (x.hypot(y) - 100.0).abs() < 1e-6 && x > 5.0 && x < 60.0 && z > 1.0 && z < 29.0
    };
    let (&edge, &good) = mesh
        .middles
        .iter()
        .find(|(e, m)| {
            on_wall(**m)
                && on_wall(mesh.positions[e.0 as usize])
                && on_wall(mesh.positions[e.1 as usize])
        })
        .unwrap();
    let [a, b] = [edge.0, edge.1].map(|v| mesh.positions[v as usize]);
    let out = Vec3([good.0[0], good.0[1], 0.0]).normalize().unwrap();
    // On the other wall; off the wall; and on it, but near one end.
    let other = good + out;
    let off = good + out * (0.02 * mesh.size.at(good));
    let turned = |angle: f64| {
        let [x, y, z] = good.0;
        let (s, c) = angle.sin_cos();
        Point3([x * c - y * s, x * s + y * c, z])
    };
    let aside = turned(0.25 * (b - a).length() / 100.0);
    for wrong in [other, off, aside, Point3([f64::NAN; 3])] {
        mesh.middles.insert(edge, wrong);
        match mesh.check() {
            Err(SurfaceDefect::MiddleNode { ends, .. }) => {
                assert_eq!((ends[0].min(ends[1]), ends[0].max(ends[1])), edge);
            }
            other => panic!("{wrong:?}: {other:?}"),
        }
    }
    mesh.middles.insert(edge, good);
    mesh.check().unwrap();
    mesh.middles.remove(&edge);
    assert!(matches!(
        mesh.check(),
        Err(SurfaceDefect::MiddleNode { .. })
    ));
}

#[test]
fn an_uneven_parameter_does_not_change_the_steps_along_an_edge() {
    // The first half of an arc of 120 degrees gets this part of the range.
    for share in [0.5, 0.03, 0.01, 0.003, 0.001] {
        let mut points = Vec::new();
        let (from, to) = (FRAC_PI_2 / 3.0, FRAC_PI_2 / 3.0 * 5.0);
        arc([0.0, 0.0], 10.0, from, to, &mut points);
        let knots = vec![0.0, 0.0, 0.0, share, share, 1.0, 1.0, 1.0];
        let (a, b) = (points[0].0, points[4].0);
        let corners = [b, [b[0], -8.0], [a[0], -8.0], a];
        let mut topo = Topology::new();
        let solid = pulled(&mut topo, spline(2, knots, &points), &corners, 6.0);
        let part = RemusSolid::new(&topo, solid).unwrap();
        let round = 10.0 * (to - from);
        let lengths = (0..part.edge_count())
            .map(|e| EdgeCarrier::new(&part, e as u32).unwrap().length())
            .filter(|l| (l / round - 1.0).abs() < 1e-3)
            .count();
        assert_eq!(lengths, 2, "share {share}");

        let m = mesh_surface(&part, &MeshOptions::new(2.0)).unwrap();
        let mut seen = 0;
        for curve in m.curves.iter().filter(|c| c.nodes.len() > 8) {
            for pair in curve.nodes.windows(2) {
                let [p, q] = [pair[0], pair[1]].map(|v| m.positions[v as usize]);
                let middle = m.middles[&(pair[0].min(pair[1]), pair[0].max(pair[1]))];
                let length = (q - p).length();
                assert!(length < 1.5 * 2.0, "share {share}: {length}");
                let skew = ((middle - p).length() - (q - middle).length()).abs() / length;
                assert!(skew < 1e-4, "share {share}: {skew}");
                seen += 1;
            }
        }
        assert!(seen >= 20, "{seen}");
    }
}

/// A closed curve of four cubics around a cushion, sharp only where it
/// starts and ends.
const CUSHION: [[f64; 2]; 13] = [
    [0.0, 0.0],
    [20.0, -6.0],
    [40.0, -6.0],
    [60.0, 0.0],
    [66.0, 2.0],
    [66.0, 28.0],
    [60.0, 30.0],
    [40.0, 36.0],
    [20.0, 36.0],
    [0.0, 30.0],
    [-6.0, 28.0],
    [-6.0, 20.0],
    [0.0, 0.0],
];

/// The rings of edges around a face, each edge with its direction.
type Rings = Vec<Vec<(usize, char)>>;

/// A STEP file of the cushion, 10 high. Its side is one face that meets
/// itself along a straight edge, or two faces if it is `split` where the
/// first piece of the curve ends. With a `square` its top is two faces, the
/// inner one 10 wide within a single edge.
fn cushion(points: &[[f64; 2]; 13], split: bool, square: bool) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut add = |text: String| {
        lines.push(format!("#{}={text};", lines.len() + 1));
        lines.len()
    };
    let list = |ids: &[usize]| {
        let ids: Vec<String> = ids.iter().map(|i| format!("#{i}")).collect();
        ids.join(",")
    };
    let knots = "(4,3,3,3,4),(0.,1.,2.,3.,4.)";
    let mut places = [Vec::new(), Vec::new()];
    let (mut corners, mut rims, mut planes) = (Vec::new(), Vec::new(), Vec::new());
    let ends = if split { vec![0, 3] } else { vec![0] };
    for (level, z) in [0.0, 10.0].into_iter().enumerate() {
        for [x, y] in points {
            places[level].push(add(format!("CARTESIAN_POINT('',({x:?},{y:?},{z:?}))")));
        }
        let start = places[level][0];
        let all = list(&places[level]);
        let at = ends.iter().map(|&i| places[level][i]);
        let at: Vec<usize> = at.map(|p| add(format!("VERTEX_POINT('',#{p})"))).collect();
        let curve = add(format!(
            "B_SPLINE_CURVE_WITH_KNOTS('',3,({all}),.UNSPECIFIED.,.F.,.F.,{knots},.UNSPECIFIED.)"
        ));
        let around: Vec<usize> = (0..at.len())
            .map(|i| {
                let (v, w) = (at[i], at[(i + 1) % at.len()]);
                add(format!("EDGE_CURVE('',#{v},#{w},#{curve},.T.)"))
            })
            .collect();
        corners.push(at);
        rims.push(around);
        let up = add(format!("DIRECTION('',(0.,0.,{:?}))", 2.0 * z / 10.0 - 1.0));
        let x = add("DIRECTION('',(1.,0.,0.))".into());
        let axes = add(format!("AXIS2_PLACEMENT_3D('',#{start},#{up},#{x})"));
        planes.push(add(format!("PLANE('',#{axes})")));
    }
    let up = add("DIRECTION('',(0.,0.,1.))".into());
    let vector = add(format!("VECTOR('',#{up},1.)"));
    let seams: Vec<usize> = (0..ends.len())
        .map(|i| {
            let line = add(format!("LINE('',#{},#{vector})", places[0][ends[i]]));
            add(format!(
                "EDGE_CURVE('',#{},#{},#{line},.T.)",
                corners[0][i], corners[1][i]
            ))
        })
        .collect();
    let grid: Vec<String> = (0..13)
        .map(|i| format!("({})", list(&[places[0][i], places[1][i]])))
        .collect();
    let side = add(format!(
        "B_SPLINE_SURFACE_WITH_KNOTS('',3,1,({}),.UNSPECIFIED.,.F.,.F.,.F.,\
         (4,3,3,3,4),(2,2),(0.,1.,2.,3.,4.),(0.,10.),.UNSPECIFIED.)",
        grid.join(",")
    ));
    let mut wanted: Vec<(usize, Rings)> = (0..ends.len())
        .map(|i| {
            let next = seams[(i + 1) % seams.len()];
            let ring = vec![
                (rims[0][i], 'T'),
                (next, 'T'),
                (rims[1][i], 'F'),
                (seams[i], 'F'),
            ];
            (side, vec![ring])
        })
        .collect();
    let back = rims[0].iter().rev().map(|&e| (e, 'F')).collect();
    let on = rims[1].iter().map(|&e| (e, 'T')).collect();
    wanted.extend([(planes[0], vec![back]), (planes[1], vec![on])]);
    if square {
        let around: Vec<usize> = [[25, 10], [35, 10], [35, 20], [25, 20], [25, 10]]
            .map(|[x, y]| add(format!("CARTESIAN_POINT('',({x}.,{y}.,10.))")))
            .to_vec();
        let v = add(format!("VERTEX_POINT('',#{})", around[0]));
        let curve = add(format!(
            "B_SPLINE_CURVE_WITH_KNOTS('',1,({}),.UNSPECIFIED.,.F.,.F.,(2,1,1,1,2),\
             (0.,1.,2.,3.,4.),.UNSPECIFIED.)",
            list(&around)
        ));
        let edge = add(format!("EDGE_CURVE('',#{v},#{v},#{curve},.T.)"));
        let top = wanted.len() - 1;
        wanted[top].1.push(vec![(edge, 'F')]);
        wanted.push((planes[1], vec![vec![(edge, 'T')]]));
    }
    let mut faces = Vec::new();
    for (surface, rings) in wanted {
        let mut bounds = Vec::new();
        for (i, edges) in rings.into_iter().enumerate() {
            let ring: Vec<usize> = edges
                .into_iter()
                .map(|(e, way)| add(format!("ORIENTED_EDGE('',*,*,#{e},.{way}.)")))
                .collect();
            let ring = add(format!("EDGE_LOOP('',({}))", list(&ring)));
            let name = if i == 0 {
                "FACE_OUTER_BOUND"
            } else {
                "FACE_BOUND"
            };
            bounds.push(add(format!("{name}('',#{ring},.T.)")));
        }
        let bounds = list(&bounds);
        faces.push(add(format!("ADVANCED_FACE('',({bounds}),#{surface},.T.)")));
    }
    let shell = add(format!("CLOSED_SHELL('',({}))", list(&faces)));
    let solid = add(format!("MANIFOLD_SOLID_BREP('',#{shell})"));
    let length = add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))".into());
    let angle = add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))".into());
    let context = add(format!(
        "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT(({}))\
         REPRESENTATION_CONTEXT('',''))",
        list(&[length, angle])
    ));
    add(format!(
        "ADVANCED_BREP_SHAPE_REPRESENTATION('',(#{solid}),#{context})"
    ));
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\n\
         ENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n")
    )
}

/// The knots of a cubic from one place to another with every piece as given.
fn cubic(places: &[f64]) -> Vec<f64> {
    let (first, last) = (places[0], places[places.len() - 1]);
    [vec![first; 3], places.to_vec(), vec![last; 3]].concat()
}

/// A square block 20 high whose top is one spline in two pieces. It rises by
/// `height(y)` within `ridge` from one border and falls slowly towards the
/// opposite one. `knots` are those at the ridge. Those for `y` are `along`,
/// which is `y` itself but for its scale.
fn topped(
    topo: &mut Topology,
    side: f64,
    ridge: f64,
    knots: [f64; 3],
    along: Vec<f64>,
    height: impl Fn(f64) -> f64,
) -> SolidId {
    let count = along.len() - 4;
    let end = along[count];
    let rows: Vec<Vec<KernelPoint>> = (0..7)
        .map(|i| {
            let (from, to, f) = if i < 3 {
                (0.0, ridge, i)
            } else {
                (side, ridge, 6 - i)
            };
            let up = f64::from(f) / 3.0;
            along
                .windows(5)
                .map(|w| {
                    let y = side * ((w[1] + w[2] + w[3]) / (3.0 * end));
                    KernelPoint::new((to - from) * up + from, y, 20.0 + up * height(y))
                })
                .collect()
        })
        .collect();
    let surface = NurbsSurface::new(
        3,
        3,
        [vec![0.0; 4], knots.to_vec(), vec![side; 4]].concat(),
        along,
        rows,
        vec![vec![1.0; count]; 7],
    );
    covered(topo, side, surface.unwrap())
}

/// A square block 20 high with this surface on its top.
fn covered(topo: &mut Topology, side: f64, surface: NurbsSurface) -> SolidId {
    let solid = make_box(topo, side, side, 20.0).unwrap();
    let is_top = |topo: &Topology, face| {
        matches!(
            topo.face(face).unwrap().surface(),
            FaceSurface::Plane { normal, .. } if normal.z() > 0.5
        )
    };
    let faces = solid_faces(topo, solid).unwrap();
    let top = faces.into_iter().find(|&f| is_top(topo, f)).unwrap();
    topo.face_mut(top)
        .unwrap()
        .set_surface(FaceSurface::Nurbs(surface));
    solid
}

/// The same with a ridge all along, highest in its middle.
fn ridged(topo: &mut Topology, ridge: f64, height: f64) -> SolidId {
    let along = cubic(&(0..=13).map(f64::from).collect::<Vec<_>>());
    topped(topo, 60.0, ridge, [ridge; 3], along, |y| {
        height * (y / 60.0 * std::f64::consts::PI).sin()
    })
}

/// The triangles the kernel starts with run across such a ridge, and their
/// middles are all on the slow side of it.
#[test]
fn a_ridge_close_to_the_border_of_a_face_is_refused_at_every_size() {
    for (ridge, height) in [(0.4, 0.5), (1.0, 0.5), (1.0, 1.5), (2.0, 0.5), (3.0, 1.0)] {
        let mut topo = Topology::new();
        let solid = ridged(&mut topo, ridge, height);
        let part = RemusSolid::new(&topo, solid).unwrap();
        for size in [2.0, 4.0, 12.0, 60.0] {
            match mesh_surface(&part, &MeshOptions::new(size)) {
                Err(MeshError::SharpInside { at, .. }) => {
                    assert!((at.0[0] - ridge).abs() < 1e-6, "{at:?}");
                }
                other => panic!("{ridge} {height} {size}: {:?}", other.err()),
            }
        }
    }
    // Lower than what counts as sharp.
    let mut topo = Topology::new();
    let solid = ridged(&mut topo, 5.0, 0.3);
    let part = RemusSolid::new(&topo, solid).unwrap();
    mesh_quadratic(&part, &MeshOptions::new(12.0)).unwrap();
}

/// The ridge is there for a small part of the border only, within pieces much
/// shorter than the first triangles are along it.
#[test]
fn a_ridge_that_fades_out_along_its_length_is_refused_at_every_size() {
    for (side, ridge, height, width, at) in [
        (600.0, 5.0, 5.0, 4.0, 0.389),
        (600.0, 5.0, 5.0, 4.0, 0.611),
        (300.0, 298.0, 2.0, 1.5, 0.985),
        (1000.0, 3.0, 3.0, 2.5, 0.389),
        (500.0, 1.5, 1.5, 1.2, 0.389),
    ] {
        let middle = side * at;
        let mut places: Vec<f64> = (-4..=4)
            .map(|k| f64::from(k).mul_add(0.75 * width, middle))
            .filter(|y| *y < side - 0.1)
            .collect();
        places.insert(0, 0.0);
        places.push(side);
        let mut topo = Topology::new();
        let solid = topped(&mut topo, side, ridge, [ridge; 3], cubic(&places), |y| {
            let off = (y - middle) / width;
            if off.abs() < 2.99 {
                height * (-0.5 * off * off).exp()
            } else {
                0.0
            }
        });
        let part = RemusSolid::new(&topo, solid).unwrap();
        for size in [side / 20.0, side / 8.0] {
            match mesh_surface(&part, &MeshOptions::new(size)) {
                Err(MeshError::SharpInside { at: p, .. }) => {
                    assert!((p.0[0] - ridge).abs() < 1e-6, "{p:?}");
                    assert!((p.0[1] - middle).abs() < 3.0 * width, "{p:?}");
                }
                other => panic!("{side} {ridge} {size}: {:?}", other.err()),
            }
        }
    }
}

/// A block with a ridge 1 from its border. Along the ridge there is one piece
/// with these weights, and the ridge is up at some of its control points. It is
/// sharp, or its top and both of its feet are round.
fn weighted(
    topo: &mut Topology,
    side: f64,
    weights: &[f64],
    height: f64,
    up: &[usize],
    is_sharp: bool,
) -> SolidId {
    let third = 1.0 / 3.0;
    let beside = if is_sharp { 2.0 * third } else { 1.0 };
    let across = [
        (0.0, 0.0),
        (third, third),
        (2.0 * third, beside),
        (1.0, 1.0),
        ((side - 1.0) * third + 1.0, beside),
        ((side - 1.0) * 2.0 * third + 1.0, third),
        (side, 0.0),
    ];
    let degree = weights.len() - 1;
    let rows = across
        .iter()
        .map(|&(x, part)| {
            let point = |j: usize| {
                let z = if up.contains(&j) { part * height } else { 0.0 };
                KernelPoint::new(x, side * j as f64 / degree as f64, 20.0 + z)
            };
            (0..=degree).map(point).collect()
        })
        .collect();
    let surface = NurbsSurface::new(
        3,
        degree,
        [vec![0.0; 4], vec![1.0; 3], vec![side; 4]].concat(),
        [vec![0.0; degree + 1], vec![1.0; degree + 1]].concat(),
        rows,
        vec![weights.to_vec(); 7],
    );
    covered(topo, side, surface.unwrap())
}

/// Where the weights are small, the control points count as much as elsewhere.
/// And nearly all of the ridge can lie within a tiny range of the parameter.
#[test]
fn weights_that_differ_strongly_along_a_ridge_do_not_hide_it() {
    let last = |degree: usize, weight: f64| [vec![1.0; degree], vec![weight]].concat();
    for (side, weights, height, up) in [
        (300.0, last(7, 60.0), 2.5, vec![1, 2]),
        (300.0, last(9, 40.0), 1.25, vec![1, 2]),
        (60.0, last(5, 1000.0), 3.0, vec![1]),
        (60.0, last(7, 300.0), 3.0, vec![1, 2]),
        (60.0, last(7, 1e-3), 3.0, vec![6]),
        (300.0, vec![1.0, 1e5, 1e10], 1.0, vec![1]),
        (300.0, vec![1e10, 1e5, 1.0], 1.0, vec![1]),
    ] {
        for is_sharp in [true, false] {
            let mut topo = Topology::new();
            let solid = weighted(&mut topo, side, &weights, height, &up, is_sharp);
            let part = RemusSolid::new(&topo, solid).unwrap();
            let result = mesh_quadratic(&part, &MeshOptions::new(side / 6.0));
            let case = format!("{side} {weights:?} {is_sharp}");
            match result {
                Ok(_) => assert!(!is_sharp, "{case}"),
                Err(MeshError::SharpInside { at, .. }) => {
                    assert!(is_sharp, "{case}");
                    assert!((at.0[0] - 1.0).abs() < 1e-6, "{case}: {at:?}");
                }
                Err(other) => panic!("{case}: {other:?}"),
            }
        }
    }
}

/// A block 30 high over the area under a cubic spline with these control
/// points and knots, turned and moved.
fn hill(
    points: &[[f64; 2]],
    knots: Vec<f64>,
    offset: [f64; 3],
    size: f64,
) -> Result<(), MeshError> {
    let points: Vec<_> = points.iter().map(|&p| (p, 1.0)).collect();
    let end = points[points.len() - 1].0;
    let curve = spline(3, knots, &points);
    let mut topo = Topology::new();
    let corners = [end, [0.0, 0.0], [60.0, 0.0], points[0].0];
    let solid = pulled(&mut topo, curve, &corners, 30.0);
    let turn = Mat4::rotation_z(0.7) * Mat4::rotation_x(1.1) * Mat4::rotation_z(-0.4);
    let matrix = Mat4::translation(offset[0], offset[1], offset[2]) * turn;
    transform_solid(&mut topo, solid, &matrix).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    mesh_surface(&part, &MeshOptions::new(size)).map(drop)
}

/// Control points of a cubic with knots that are not repeated, one of them
/// taken `times` over.
fn repeated(points: &[[f64; 2]], which: usize, times: usize) -> (Vec<[f64; 2]>, Vec<f64>) {
    let mut all = points[..which].to_vec();
    all.extend(vec![points[which]; times]);
    all.extend(&points[which + 1..]);
    let pieces = u32::try_from(all.len() - 3).unwrap();
    (all, cubic(&(0..=pieces).map(f64::from).collect::<Vec<_>>()))
}

const PLACES: [[f64; 3]; 3] = [[0.0; 3], [3e4, -2.1e4, 1.2e4], [1e5, -3e5, 2e5]];

fn assert_turn(result: Result<(), MeshError>, degrees: f64) {
    match result {
        Err(MeshError::SharpInside { angle, .. }) => {
            assert!(
                (angle - degrees).abs() < 0.5,
                "{angle} instead of {degrees}"
            );
        }
        other => panic!("{other:?} instead of {degrees}"),
    }
}

/// The derivative of the surface is zero there, and what is computed for it
/// is rounding.
#[test]
fn repeated_control_points_on_a_smooth_stretch_are_no_sharp_edge() {
    let points = [
        [60.0, 20.0],
        [50.0, 20.0],
        [40.0, 20.0],
        [30.0, 20.0],
        [20.0, 22.0],
        [10.0, 24.0],
        [0.0, 25.0],
    ];
    for times in [2, 3, 4] {
        for offset in PLACES {
            let (points, knots) = repeated(&points, 2, times);
            if let Err(error) = hill(&points, knots, offset, 12.0) {
                panic!("{times} {offset:?}: {error}");
            }
        }
    }
}

/// With four of them a whole piece is no longer than a point, and the surface
/// goes on in another direction behind it.
#[test]
fn repeated_control_points_at_a_corner_are_a_sharp_edge() {
    let hat = [
        [60.0, 20.0],
        [50.0, 22.0],
        [40.0, 24.0],
        [30.0, 26.0],
        [20.0, 24.0],
        [10.0, 22.0],
        [0.0, 20.0],
    ];
    for times in [3, 4, 5] {
        for offset in PLACES {
            let (points, knots) = repeated(&hat, 3, times);
            assert_turn(
                hill(&points, knots, offset, 12.0),
                2.0 * 0.2_f64.atan().to_degrees(),
            );
        }
    }
}

/// Knots this close hold the surface like one that is repeated.
#[test]
fn knots_with_a_tiny_gap_are_one_knot() {
    let along = cubic(&(0..=13).map(f64::from).collect::<Vec<_>>());
    for gap in [1e-12, 1e-9, 1e-7, 1e-6] {
        for knots in [[0.0, gap, gap], [0.0, 0.0, gap], [0.0, 0.5 * gap, gap]] {
            let mesh = |ridge: f64, height: f64| {
                let mut topo = Topology::new();
                let knots = knots.map(|k| ridge + k);
                let solid = topped(&mut topo, 60.0, ridge, knots, along.clone(), |y| {
                    height * (y / 60.0 * std::f64::consts::PI).sin()
                });
                let part = RemusSolid::new(&topo, solid).unwrap();
                mesh_surface(&part, &MeshOptions::new(12.0)).map(drop)
            };
            for (ridge, height) in [(1.0, 1.0), (30.0, 6.0)] {
                match mesh(ridge, height) {
                    Err(MeshError::SharpInside { at, .. }) => {
                        assert!((at.0[0] - ridge).abs() < 1e-5, "{at:?}");
                    }
                    other => panic!("{knots:?} {ridge}: {other:?}"),
                }
                // The same knots in a flat surface.
                mesh(ridge, 0.0).unwrap();
            }
        }
    }
}

#[test]
fn a_sharp_edge_inside_a_face_is_refused() {
    let mesh = |change: &dyn Fn(&mut [[f64; 2]; 13]), size: f64| {
        let mut points = CUSHION;
        change(&mut points);
        let mut topo = Topology::new();
        let solids = read_step(&cushion(&points, false, false), &mut topo).unwrap();
        let part = RemusSolid::new(&topo, solids[0]).unwrap();
        mesh_surface(&part, &MeshOptions::new(size)).map(|m| m.report)
    };
    let refused = |change: &dyn Fn(&mut [[f64; 2]; 13]), at: [f64; 2]| {
        for size in [4.0, 12.0, 60.0] {
            match mesh(change, size) {
                Err(MeshError::SharpInside { at: p, angle, .. }) => {
                    let off = (p.0[0] - at[0]).hypot(p.0[1] - at[1]);
                    assert!(off < 1e-2 && angle > 20.0, "{p:?} {angle}");
                }
                other => panic!("{other:?}"),
            }
        }
    };
    // Where the ends of the closed curve meet.
    refused(&|_| (), CUSHION[0]);
    // Between two pieces, with the ends made smooth.
    let smooth = |p: &mut [[f64; 2]; 13]| p[11] = [-20.0, 6.0];
    refused(
        &|p| {
            smooth(p);
            p[4] = [60.0, 10.0];
        },
        CUSHION[3],
    );
    // The same 1 mm beside the edge where the face meets itself, far less
    // than the size of an element.
    refused(
        &|p| {
            smooth(p);
            (p[1], p[2], p[3]) = ([0.3333, -0.1], [0.6667, -0.2], [1.0, -0.3]);
            p[4] = [60.0, 5.0];
        },
        [1.0, -0.3],
    );
    // Smooth all around, it is a part like any other.
    mesh(&smooth, 4.0).unwrap();
}

/// The surface turns by a right angle along both edges between the faces.
#[test]
fn a_sharp_edge_between_two_faces_of_one_surface_is_no_fault() {
    let mut points = CUSHION;
    points[4] = [60.0, 10.0];
    let mut topo = Topology::new();
    let solids = read_step(&cushion(&points, true, false), &mut topo).unwrap();
    let part = RemusSolid::new(&topo, solids[0]).unwrap();
    for size in [4.0, 12.0, 60.0] {
        let (mesh, _) = mesh_quadratic(&part, &MeshOptions::new(size)).unwrap();
        assert_eq!(mesh.surface.carriers.len(), 4);
    }
}

#[test]
fn a_corner_inside_an_edge_gets_a_node() {
    let mut points = CUSHION;
    points[11] = [-20.0, 6.0];
    let mut topo = Topology::new();
    let solids = read_step(&cushion(&points, false, true), &mut topo).unwrap();
    let part = RemusSolid::new(&topo, solids[0]).unwrap();
    for size in [3.0, 7.0, 15.0, 25.0, 60.0] {
        let m = mesh_surface(&part, &MeshOptions::new(size)).unwrap();
        for corner in [[25.0, 10.0], [35.0, 10.0], [35.0, 20.0], [25.0, 20.0]] {
            let at = Point3::new(corner[0], corner[1], 10.0);
            let near = m.positions.iter().map(|p| (*p - at).length());
            assert!(near.fold(1.0, f64::min) < 1e-9, "{size} {corner:?}");
        }
        let mut areas = vec![0.0; m.carriers.len()];
        for (t, &tag) in m.triangles.iter().zip(&m.tags) {
            let [a, b, c] = t.map(|v| m.positions[v as usize]);
            areas[tag as usize] += 0.5 * (b - a).cross(c - a).length();
        }
        assert!(areas.iter().any(|a| (a - 100.0).abs() < 1e-9), "{areas:?}");
    }
}
