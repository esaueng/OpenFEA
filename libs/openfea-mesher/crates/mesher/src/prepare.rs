//! What holds for a part whatever the size of the elements.
//!
//! These are its faces and edges, how large it is, and that it has no sharp
//! edge inside a face. They are found once, from a triangulation as fine as
//! the part is large, before the kernel is asked for one as fine as the
//! elements are small.

use openfea_tetra::TetraError;
use openfea_tetra::math::{HashMap, Point3};
use std::cell::{Cell, OnceCell};
use std::collections::hash_map::Entry;

use crate::carrier::{EdgeCarrier, FaceCarrier};
use crate::crease::refuse_creases;
use crate::cut::CutPart;
use crate::local::{FaceSize, Local, Rules};
use crate::measure;
use crate::part::{KernelError, Part, Triangulation};
use crate::seed::Seed;
use crate::shorter::Shorter;
use crate::straight::Straights;
use crate::stretch::{Ends, Map};
use crate::surface::shell_volumes;
use crate::work::LONG;
use crate::{MeshError, MeshOptions};

/// Distance of the first triangulation from the faces, as a part of the
/// largest side of the part.
const CHORD: f64 = 0.01;
/// Largest turn between neighbouring triangles, in radians.
pub(crate) const TURN: f64 = 0.2;
/// The kernel is not asked for a triangulation further from the faces than
/// this part of the largest side: what it makes of that is no solid.
const LARGEST_CHORD: f64 = 0.05;
/// Sizes are cut to this many times the largest side. Beyond that they change
/// nothing about the elements, but edges of the part would count as tiny.
const LARGEST_SIZE: f64 = 10.0;

/// A part with everything about it that no option changes, and the sizes asked
/// for on its faces.
pub struct Prepared<'a> {
    pub(crate) part: &'a dyn Part,
    /// The faces in the order of the part.
    pub(crate) faces: Vec<FaceCarrier<'a>>,
    /// The edges between two different faces, as pieces without a corner.
    pub(crate) edges: HashMap<u32, Vec<EdgeCarrier<'a>>>,
    /// Longest side of the box around the part.
    extent: f64,
    /// Area of its faces.
    area: f64,
    volume: OnceCell<f64>,
    /// The first triangulation.
    pub(crate) start: Triangulation,
    straights: OnceCell<Straights>,
    /// The sizes asked for on single faces.
    rules: Option<Rules>,
    /// See [`Self::work`].
    work: Cell<usize>,
}

impl std::fmt::Debug for Prepared<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Prepared")
            .field("faces", &self.faces.len())
            .field("extent", &self.extent)
            .field("area", &self.area)
            .finish_non_exhaustive()
    }
}

impl<'a> Prepared<'a> {
    /// Look at `part`.
    ///
    /// # Errors
    /// Refuses a part that the kernel can not triangulate, that is too large
    /// for numbers, or that has a sharp edge inside a face.
    pub fn new(part: &'a dyn Part) -> Result<Self, MeshError> {
        let extent = rough_extent(part)?;
        let count = part.face_count() as u32;
        let faces = (0..count)
            .map(|face| FaceCarrier::new(part, face))
            .collect::<Result<Vec<_>, _>>()?;
        let mut owner: HashMap<u32, u32> = HashMap::default();
        let mut edges = HashMap::default();
        for face in 0..count {
            for &edge in part.face_edges(face) {
                let first = *owner.entry(edge).or_insert(face);
                if first != face && !edges.contains_key(&edge) {
                    edges.insert(edge, EdgeCarrier::pieces(part, edge)?);
                }
            }
        }
        let start = triangulate(part, CHORD * extent)?;
        let extent = extent_of(&start.positions);
        let area = area_of(&start);
        refuse_creases(part, &faces, &edges, &start, extent)?;
        Ok(Self {
            part,
            faces,
            edges,
            extent,
            area,
            volume: OnceCell::new(),
            start,
            straights: OnceCell::new(),
            rules: None,
            work: Cell::new(0),
        })
    }

    /// The same with sizes on single faces besides those of `options`.
    pub(crate) fn with_sizes(mut self, options: &MeshOptions, wanted: &[FaceSize]) -> Self {
        self.rules = Rules::new(&self, options, wanted);
        self
    }

    /// The sizes on single faces for these options, which may be larger than
    /// those asked for.
    pub(crate) fn local(&self, options: &MeshOptions) -> Option<Local> {
        let rules = self.rules.as_ref()?;
        Some(rules.field(rules.factor(options.max_size)))
    }

    /// Count triangles and tetrahedra made for this part.
    pub(crate) fn count(&self, triangles: usize, tets: usize) {
        let made = triangles.saturating_mul(4).saturating_add(tets);
        self.work.set(self.work.get().saturating_add(made));
    }

    /// The tetrahedra of all meshes that were made so far, and four times their
    /// triangles, which take about that much longer.
    pub(crate) fn work(&self) -> usize {
        self.work.get()
    }

    /// Take what was counted after this off again.
    pub(crate) fn forget(&self, before: usize) {
        self.work.set(before);
    }

    /// The same for a shorter part, whose first triangulation is known.
    ///
    /// # Errors
    /// The kernel can not give an edge again.
    pub(crate) fn of_shorter(part: &'a Shorter<'_>) -> Result<Self, MeshError> {
        let count = part.face_count() as u32;
        let faces = (0..count)
            .map(|face| FaceCarrier::new(part, face))
            .collect::<Result<Vec<_>, _>>()?;
        let mut edges = HashMap::default();
        for face in 0..count {
            for &edge in part.face_edges(face) {
                if let Entry::Vacant(new) = edges.entry(edge) {
                    new.insert(EdgeCarrier::pieces(part, edge)?);
                }
            }
        }
        let start = part.start.clone();
        // Flat triangles, so a little off. It only tells what is far too much.
        let volume = shell_volumes(&start.positions, &start.triangles);
        Ok(Self {
            part,
            faces,
            edges,
            extent: extent_of(&start.positions),
            area: area_of(&start),
            volume: OnceCell::from(0.98 * volume.iter().sum::<f64>()),
            start,
            straights: OnceCell::new(),
            rules: None,
            work: Cell::new(0),
        })
    }

    /// The same for a part whose faces are cut where others touch it, with the sizes
    /// on its faces. They are on the same surfaces as those of `whole`.
    ///
    /// # Errors
    /// The kernel can not give an edge again.
    pub(crate) fn of_cut(part: &'a CutPart<'_, '_>) -> Result<Self, MeshError> {
        let count = part.face_count() as u32;
        let faces = (0..count)
            .map(|face| FaceCarrier::new(part, face))
            .collect::<Result<Vec<_>, _>>()?;
        let mut owner: HashMap<u32, u32> = HashMap::default();
        let mut edges = HashMap::default();
        for face in 0..count {
            for &edge in part.face_edges(face) {
                let first = *owner.entry(edge).or_insert(face);
                if first != face && !edges.contains_key(&edge) {
                    edges.insert(edge, EdgeCarrier::pieces(part, edge)?);
                }
            }
        }
        let whole = part.whole();
        let volume = whole.volume.get().copied();
        Ok(Self {
            part,
            faces,
            edges,
            extent: whole.extent,
            area: whole.area,
            volume: volume.map_or_else(OnceCell::new, OnceCell::from),
            start: part.start.clone(),
            straights: OnceCell::new(),
            rules: None,
            work: Cell::new(0),
        })
    }

    /// Longest side of the box around the part.
    pub(crate) const fn extent(&self) -> f64 {
        self.extent
    }

    /// The largest coordinate of the part.
    pub(crate) fn far(&self) -> f64 {
        let all = self.start.positions.iter().flat_map(|p| p.0);
        all.fold(0.0, |far, c| far.max(c.abs()))
    }

    /// How far the first triangulation is from the faces at most.
    pub(crate) fn start_chord(&self) -> f64 {
        CHORD * self.extent
    }

    /// The sizes on single faces.
    pub(crate) const fn rules(&self) -> Option<&Rules> {
        self.rules.as_ref()
    }

    /// What can be taken out of the straight pieces of the part for these
    /// options, if it has any. Next to a face with a size of its own nothing is,
    /// as far as that is felt.
    pub(crate) fn map(&self, options: &MeshOptions, ends: Ends) -> Option<Map> {
        let size = self.within_part(options).max_size;
        let near = self.rules.as_ref().map_or_else(Vec::new, |rules| {
            rules.reaches(size, rules.factor(options.max_size))
        });
        self.straights
            .get_or_init(|| Straights::new(self))
            .map(self, size, ends, &near)
    }

    /// The part of its area that is left without what can be taken out.
    pub(crate) fn kept(&self, options: &MeshOptions, ends: Ends) -> f64 {
        self.map(options, ends).map_or(1.0, |map| {
            let mut start = self.start.clone();
            for p in &mut start.positions {
                *p = map.squeeze(*p);
            }
            area_of(&start) / self.area
        })
    }

    /// The options with no size far larger than the part.
    pub(crate) fn within_part(&self, options: &MeshOptions) -> MeshOptions {
        let largest = LARGEST_SIZE * self.extent;
        MeshOptions {
            max_size: options.max_size.min(largest),
            min_size: options.min_size.min(largest),
            ..*options
        }
    }

    /// Whether larger sizes than these would change nothing: all of them are
    /// cut to the same largest one.
    pub(crate) fn is_coarsest(&self, options: &MeshOptions) -> bool {
        let least = MeshOptions::FEWEST_PER_CIRCLE;
        let largest = LARGEST_SIZE * self.extent;
        let on_faces = self.rules.as_ref().map_or(f64::INFINITY, |rules| {
            rules.least() * rules.factor(options.max_size)
        });
        options.min_size.min(on_faces) >= largest && options.elements_per_circle <= least
    }

    /// Refuse sizes that are far too small for the part.
    ///
    /// No triangle has edges much longer than the size, which gives a lower
    /// bound for how many cover the part.
    pub(crate) fn within_reach(&self, options: &MeshOptions) -> Result<(), MeshError> {
        // A size may be so small that its square is zero.
        if self.area <= options.max_triangles as f64 * largest_triangle(options.max_size) {
            Ok(())
        } else {
            Err(MeshError::TooManyTriangles {
                limit: options.max_triangles,
            })
        }
    }

    /// The same for the sizes on single faces, for the general one of `asked`,
    /// where the elements have equal sides.
    pub(crate) fn rules_within_reach(
        &self,
        asked: &MeshOptions,
        limit: usize,
    ) -> Result<(), MeshError> {
        let Some(rules) = &self.rules else {
            return Ok(());
        };
        let least = rules.triangles(rules.factor(asked.max_size), largest_triangle);
        if least <= limit as f64 {
            Ok(())
        } else {
            Err(MeshError::TooManyTriangles { limit })
        }
    }

    /// Refuse sizes that would fill the part with more than `most` tetrahedra.
    ///
    /// None of their edges is much longer than the size either. Nothing is
    /// refused as long as the volume is not measured.
    pub(crate) fn within_filling(
        &self,
        options: &MeshOptions,
        most: usize,
    ) -> Result<(), MeshError> {
        let largest = (LONG * options.max_size).powi(3) / (6.0 * 2.0_f64.sqrt());
        match self.volume.get() {
            Some(volume) if *volume > most as f64 * largest => {
                Err(MeshError::Fill(TetraError::WorkLimit {
                    what: "tets",
                    limit: most,
                }))
            }
            _ => Ok(()),
        }
    }

    /// The closed triangulation to start from for elements of about `size`.
    pub(crate) fn triangulate(&self, size: f64) -> Result<Triangulation, MeshError> {
        let chord = (0.02 * size).min(LARGEST_CHORD * self.extent);
        triangulate(self.part, chord)
    }

    /// The pieces of an edge between two faces.
    pub(crate) fn pieces(&self, edge: u32) -> &[EdgeCarrier<'a>] {
        self.edges.get(&edge).map_or(&[], Vec::as_slice)
    }

    /// Volume of the part, if it was measured.
    /// Area of its faces on the first triangulation.
    pub(crate) const fn area(&self) -> f64 {
        self.area
    }

    /// Volume inside the first triangulation.
    pub(crate) fn start_volume(&self) -> f64 {
        let shells = shell_volumes(&self.start.positions, &self.start.triangles);
        shells.iter().sum()
    }

    /// Take over the volume of a part with the same surface.
    pub(crate) fn take_volume(&self, volume: f64) {
        let _ = self.volume.set(volume);
    }

    pub(crate) fn known_volume(&self) -> Option<f64> {
        self.volume.get().copied()
    }

    /// Volume of the part, measured on the first starting triangulation.
    pub(crate) fn volume(&self, seed: &Seed<'_>) -> Result<f64, MeshError> {
        if let Some(&volume) = self.volume.get() {
            return Ok(volume);
        }
        let volume = measure::volume(seed)?;
        Ok(*self.volume.get_or_init(|| volume))
    }
}

/// Area of the largest triangle with elements of this size.
fn largest_triangle(size: f64) -> f64 {
    0.25 * 3.0_f64.sqrt() * (LONG * size).powi(2)
}

/// A triangulation whose coordinates can be calculated with.
fn triangulate(part: &dyn Part, chord: f64) -> Result<Triangulation, MeshError> {
    let start = part.triangulate(chord, TURN)?;
    if start.positions.iter().all(is_usable) {
        Ok(start)
    } else {
        Err(unusable().into())
    }
}

/// Beyond this the squares and products of lengths are no numbers.
fn is_usable(p: &Point3) -> bool {
    p.0.iter().all(|c| c.abs() < 1e100)
}

fn unusable() -> KernelError {
    KernelError {
        task: "the starting triangulation",
        reason: "it has a coordinate that is no usable number".into(),
    }
}

fn area_of(all: &Triangulation) -> f64 {
    all.triangles.iter().map(|t| triangle_area(all, t)).sum()
}

/// Area of one triangle.
pub(crate) fn triangle_area(all: &Triangulation, t: &[u32; 3]) -> f64 {
    let [a, b, c] = t.map(|v| all.positions[v as usize]);
    0.5 * (b - a).cross(c - a).length()
}

pub(crate) fn extent_of(points: &[Point3]) -> f64 {
    (0..3)
        .map(|k| {
            let ends = points
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
                    (lo.min(p.0[k]), hi.max(p.0[k]))
                });
            ends.1 - ends.0
        })
        .fold(0.0, f64::max)
}

/// The size of the part as its corners and edges show it.
fn rough_extent(part: &dyn Part) -> Result<f64, MeshError> {
    let mut points = part.vertices().to_vec();
    for face in 0..part.face_count() as u32 {
        for &edge in part.face_edges(face) {
            let curve = part.curve(edge)?;
            let (t0, t1) = curve.range();
            points.extend((0..=8).map(|i| curve.at((t1 - t0) * f64::from(i) / 8.0 + t0)));
        }
    }
    let mut extent = extent_of(&points);
    if points.iter().all(is_usable) && extent <= 0.0 {
        // A ball without edges. The roughest triangles tell how large it is.
        extent = extent_of(&triangulate(part, 1e9)?.positions);
    }
    if points.iter().all(is_usable) && extent > 0.0 {
        Ok(extent)
    } else {
        Err(unusable().into())
    }
}
