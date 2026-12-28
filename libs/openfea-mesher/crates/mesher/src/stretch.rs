//! Elements that are longer along a straight pipe or bar than across it.
//!
//! Round a pipe the elements have to be small, and with equal sides a long
//! one needs far more of them than its solution does: along it stresses change
//! slowly. So most of each straight piece of the part (`straight`) is taken
//! out. The shorter part that is left (`shorter`) has the ends of the pieces,
//! the bends and the flanges, and is meshed like any other, with a flat section
//! where something was taken out. The section is then drawn out over the
//! missing length in layers (`sweep`): each of its triangles makes one prism of
//! three tetrahedra per layer.
//!
//! In a straight piece every section is the same, so all nodes of a layer are
//! on the exact faces, and an element is as good as its triangle in the section
//! is and as its layer is thick. Both are known before the layers are made, and
//! so is the number of nodes.
//!
//! The finished mesh goes through the same checks as any other, on the part
//! itself.

use openfea_tetra::math::{Point3, Vec3};

/// Largest length of an element along a straight piece, as a multiple of its
/// size across.
///
/// This is a choice and not a derived limit. `docs/architecture/mesher.md` has
/// what it does to displacements and stresses.
pub const LARGEST: f64 = 12.0;

/// How elements were made longer along the straight pieces of the part to stay
/// within [`crate::MeshOptions::max_nodes`].
#[derive(Debug, Clone, PartialEq)]
pub struct Stretching {
    /// Largest length along a piece for the same size across, at most
    /// [`LARGEST`].
    pub factor: f64,
    /// How much larger than elsewhere the elements were allowed to be across
    /// the straight pieces, away from their ends. One if that was not needed.
    pub across: f64,
    /// How much stiffer in twist the longest elements make a straight piece than
    /// its section is, as a part of that: the most for any piece, for a
    /// Poisson's ratio of 0.3 and ten-node elements with four places of
    /// integration. Long elements that go around a curve can not follow a twist.
    /// In a pipe or a closed section that is hardly felt, in a thin open one it
    /// is. Bending and pull are not affected.
    pub twist: f64,
    /// How much stiffer the longest elements are than the section where its walls
    /// bend across the piece, as pressure inside or a load on two opposite walls
    /// makes them do, as a part of that. It is the most for any piece and any of
    /// these loads: three that grow in proportion to the distance from the middle
    /// of the section, pressure in each of its hollows, and one on each thin flat
    /// wall that has no hollow beside it. The change of shape is too small by
    /// about this part. The rest of what `twist` says holds here too.
    pub walls: f64,
    /// Length of the longest elements along a piece over the width of the widest
    /// flat wall of its section, between the corners: the most for any piece. Only
    /// walls at least 20 times as wide as thick count, and it is zero without one.
    /// Pushed along the piece, such walls buckle in waves about as long as they are
    /// wide, which long elements can not follow. The load at which they do was 11 to
    /// 30% too high at 0.2 to 0.25, 16 to 72% at 0.4 to 0.6, and 52% at 0.23 with
    /// walls of different thickness (`docs/architecture/mesher.md`).
    pub panel: f64,
    /// The straight pieces, without their ends, where nothing is stretched.
    pub runs: Vec<Run>,
    /// Nodes the size asked for needs without this, if such a mesh was
    /// finished.
    pub needed_nodes: Option<usize>,
    /// The limit.
    pub max_nodes: usize,
    /// The largest distance between a curved side of a section and its chord.
    pub(crate) bulge: f64,
    /// Whether the piece with the largest `twist` has an open section.
    pub(crate) open: bool,
}

/// A piece of the part with longer elements.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Run {
    /// Where the elements start to get longer, in the middle of the piece's
    /// section.
    pub ends: [Point3; 2],
    /// How much longer they are halfway between.
    pub factor: f64,
}

/// How the elements along straight pieces are made longer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Longer {
    /// [`Stretching::across`].
    pub across: f64,
    pub ends: Ends,
    /// How far a side round a curve of the section may be from it, if the
    /// elements there have to be as short as it takes for the stiffness in
    /// twist.
    pub bulge: Option<f64>,
    /// How the places on the two sides of a wall are made to face each other.
    pub places: Places,
}

/// Where the nodes are on edges of a section with a thin wall between them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Places {
    /// An edge takes over those of the one across the wall ([`crate::opposite`]).
    Facing,
    /// It leaves out more of them, to have fewer nodes.
    Fewer,
    /// Every edge has its own. The walls can be much too stiff then, so this is
    /// for sections where the others lead to no mesh of the size asked for.
    Own,
}

/// What stays as it is next to the ends of a straight piece. All lengths are
/// multiples of its width.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Ends {
    /// The least length at each end, and the most if elements are that long.
    pub near: [f64; 2],
    /// A piece is used from this length on.
    pub slender: f64,
}

impl Ends {
    /// What happens at the end of a piece is not felt much further in.
    /// Elements more than three times larger than the part is wide are not
    /// reckoned with, however large the size asked for.
    pub(crate) const USUAL: Self = Self {
        near: [1.05, 3.0],
        slender: 6.0,
    };
    /// Where the ends of many pieces need too many nodes. The layers next to
    /// them are as thin as the elements are wide, and only grow from there.
    pub(crate) const SHORT: Self = Self {
        near: [0.5, 0.5],
        slender: 3.0,
    };
    /// The same for sections that need all nodes for their stiffness in twist.
    pub(crate) const SHORTEST: Self = Self {
        near: [0.25, 0.25],
        slender: 3.0,
    };
}

/// A length taken out of a straight piece.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Cut {
    /// What is taken out, along the direction of the step.
    pub from: f64,
    pub to: f64,
    /// Length on both sides of it over which the triangles of the kernel are
    /// drawn together, so that they reach across the section.
    pub margin: f64,
    /// Where the section is on the shorter part.
    pub at: f64,
}

/// Straight pieces along one direction.
#[derive(Debug, Clone)]
pub(crate) struct Step {
    pub way: Vec3,
    /// In ascending order and apart from each other.
    pub cuts: Vec<Cut>,
}

impl Cut {
    /// Three planes at which the kernel's triangles are divided. The one in the
    /// middle becomes the section.
    pub(crate) fn planes(&self) -> [f64; 3] {
        [
            self.from - self.margin,
            f64::midpoint(self.from, self.to),
            self.to + self.margin,
        ]
    }

    /// How far what is beyond has moved.
    pub(crate) fn shift(&self) -> f64 {
        self.at - self.to
    }
}

impl Step {
    fn moved(&self, p: Point3, to: impl Fn(f64) -> f64) -> Point3 {
        let at = self.way.dot(Vec3(p.0));
        p + self.way * (to(at) - at)
    }

    /// To the shorter part; what is taken out goes to the section.
    pub(crate) fn shorten(&self, p: Point3) -> Point3 {
        self.moved(p, |at| {
            let i = self.cuts.partition_point(|c| c.from <= at);
            i.checked_sub(1).map_or(at, |i| {
                let cut = self.cuts[i];
                (at + cut.shift()).max(cut.at)
            })
        })
    }

    /// To the shorter part for the triangles of the kernel: around a section
    /// they are drawn together instead of cut off.
    pub(crate) fn squeeze(&self, p: Point3) -> Point3 {
        self.moved(p, |at| {
            let i = self.cuts.partition_point(|c| c.planes()[0] <= at);
            i.checked_sub(1).map_or(at, |i| {
                let cut = self.cuts[i];
                let [low, middle, high] = cut.planes();
                if at >= high {
                    at + cut.shift()
                } else {
                    (at - middle) * cut.margin / (middle - low) + cut.at
                }
            })
        })
    }

    /// Back from [`Self::squeeze`].
    fn release(&self, p: Point3) -> Point3 {
        self.moved(p, |at| {
            let i = self.cuts.partition_point(|c| c.at - c.margin <= at);
            i.checked_sub(1).map_or(at, |i| {
                let cut = self.cuts[i];
                let [low, middle, _] = cut.planes();
                if at >= cut.at + cut.margin {
                    at - cut.shift()
                } else {
                    (at - cut.at) * (middle - low) / cut.margin + middle
                }
            })
        })
    }

    /// Number of sections before a place on the part.
    pub(crate) fn passed(&self, p: Point3) -> usize {
        let at = self.way.dot(Vec3(p.0));
        self.cuts.partition_point(|c| c.planes()[1] <= at)
    }
}

/// What is taken out of the part, one direction after another.
#[derive(Debug, Clone, Default)]
pub(crate) struct Map {
    pub steps: Vec<Step>,
    pub runs: Vec<Run>,
}

impl Map {
    /// From the part to the shorter one.
    pub(crate) fn shorten(&self, p: Point3) -> Point3 {
        self.steps.iter().fold(p, |p, step| step.shorten(p))
    }

    /// The same with the triangles of the kernel around the sections.
    pub(crate) fn squeeze(&self, p: Point3) -> Point3 {
        self.steps.iter().fold(p, |p, step| step.squeeze(p))
    }

    /// Back from there.
    pub(crate) fn release(&self, p: Point3) -> Point3 {
        self.steps.iter().rev().fold(p, |p, step| step.release(p))
    }
}

/// Heights of the layers over a length: the first and the last are `first` high
/// or less, and from there they grow up to `largest`.
pub(crate) fn layers(length: f64, first: f64, largest: f64) -> Vec<f64> {
    /// Growth from one layer to the next.
    const GROWTH: f64 = 1.3;
    let first = first.min(largest);
    let (mut up, mut left) = (Vec::new(), length);
    let mut height = first;
    while height < largest && left > 2.0 * height {
        up.push(height);
        left -= 2.0 * height;
        height = (height * GROWTH).min(largest);
    }
    // What is left must not make a layer much thinner than its neighbours.
    while left < 0.5 * height
        && let Some(last) = up.pop()
    {
        left += 2.0 * last;
        height = last;
    }
    let count = (left / height).ceil().max(1.0) as usize;
    let mut out = up.clone();
    out.extend(std::iter::repeat_n(left / count as f64, count));
    out.extend(up.iter().rev());
    out
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::carrier::distance;

    /// From 10 to 30, and then from 45 to 95 along a direction at an angle to
    /// the first.
    fn map() -> Map {
        let step = |way: Vec3, from: f64, to: f64| Step {
            way: way.normalize().unwrap(),
            cuts: vec![Cut {
                from,
                to,
                margin: 2.0,
                at: from,
            }],
        };
        Map {
            steps: vec![
                step(Vec3::new(0.0, 0.0, 1.0), 10.0, 30.0),
                step(Vec3::new(3.0, 0.0, 4.0), 45.0, 95.0),
            ],
            runs: Vec::new(),
        }
    }

    #[test]
    fn a_place_comes_back_from_the_shorter_part() {
        let map = map();
        for i in 0..400 {
            let f = f64::from(i);
            let p = Point3([f.sin() * 90.0, f.cos() * 40.0, f * 0.4 - 10.0]);
            assert!(distance(map.release(map.squeeze(p)), p) < 1e-11);
        }
        // Nothing moves before the first section, and all by the same behind
        // the last one, whatever the triangles around them do.
        let p = Point3([-20.0, 1.0, 2.0]);
        assert_eq!((map.shorten(p), map.squeeze(p)), (p, p));
        let [p, q] = [100.0, 130.0].map(|z| Point3([z, 5.0, z]));
        let moved = map.shorten(p) - p;
        assert!((moved.length() - Vec3::new(30.0, 0.0, 60.0).length()).abs() < 1e-9);
        assert!((map.shorten(q) - q - moved).length() < 1e-9);
        assert!((map.squeeze(q) - q - moved).length() < 1e-9);
        // All that is taken out is on the section.
        let [p, q] = [11.0, 29.0].map(|z| map.steps[0].shorten(Point3([1.0, 2.0, z])));
        assert_eq!((p, q), (Point3([1.0, 2.0, 10.0]), Point3([1.0, 2.0, 10.0])));
    }

    #[test]
    fn layers_grow_from_both_ends_and_fill_the_length() {
        for (length, first, largest) in [
            (1000.0, 3.0, 24.0),
            (1000.0, 3.0, 3.0),
            (20.0, 3.0, 24.0),
            (2.0, 3.0, 24.0),
            (7.0, 3.0, 24.0),
            (6.1, 3.0, 24.0),
            (13.9, 3.0, 24.0),
        ] {
            let all = layers(length, first, largest);
            assert!((all.iter().sum::<f64>() - length).abs() < 1e-9);
            assert!(all[0] <= first && all[all.len() - 1] <= first);
            assert!(all.iter().all(|h| *h > 0.0 && *h <= largest + 1e-12));
            assert!(all.windows(2).all(|w| w[1] / w[0] < 1.31 + 1e-9), "{all:?}");
            assert!(all.iter().eq(all.iter().rev()), "{all:?}");
            let thinnest = all.iter().copied().fold(f64::INFINITY, f64::min);
            assert!(thinnest >= 0.3 * first.min(length), "{all:?}");
        }
        assert_eq!(layers(1000.0, 3.0, 3.0).len(), 334);
    }
}
