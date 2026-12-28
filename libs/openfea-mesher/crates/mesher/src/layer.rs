//! One layer of the elements that are drawn out along a straight piece
//! ([`crate::sweep`]): each triangle of the section makes a prism, which is
//! divided into tetrahedra.
//!
//! A node of the section makes a column through the layer, with one element
//! along it or several. Where the outline is round more of them can be needed
//! than where it is straight (`crate::twist`). A prism is filled from below: the
//! column whose next node is the lowest goes there, which makes one
//! tetrahedron, until all three are at the top. Which of two columns is the
//! first depends on these two alone, so prisms side by side fit together.

use openfea_tetra::math::{HashMap, HashSet, Point3, orient2d};
use smallvec::{SmallVec, smallvec};

use crate::section::Section;
use crate::volume::sicn;

/// A node of the section and its number along the column.
pub type Corner = (u32, u32);

/// The way in which the sides between the prisms of a layer are divided: from
/// the first of two corners below to the second one above.
#[derive(Debug, Default)]
pub struct Leaning(HashSet<(u32, u32)>);

impl Leaning {
    /// The way that makes the best elements.
    ///
    /// In a thin wall most triangles have one long side, and the elements are
    /// best if the way from one end of it to the other leads over the third
    /// corner. All around the middle of the section it does. Where it does not,
    /// single sides are turned.
    pub fn new(section: &Section, height: f64) -> Self {
        let count = section.places.len() as f64;
        let sum = |k: usize| section.places.iter().map(|p| p[k]).sum::<f64>();
        let middle = [sum(0) / count, sum(1) / count];
        let at = |v: u32| section.places[v as usize];
        let round = |a: u32, b: u32| {
            // The same whichever is named first.
            orient2d(middle, at(a.min(b)), at(a.max(b))) >= 0.0
        };
        let mut around: HashMap<(u32, u32), SmallVec<[usize; 2]>> = HashMap::default();
        let mut leaning = Self::default();
        for (i, t) in section.triangles.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (t[k].min(t[(k + 1) % 3]), t[k].max(t[(k + 1) % 3]));
                around.entry((a, b)).or_default().push(i);
                let way = if round(a, b) { (a, b) } else { (b, a) };
                leaning.0.insert(way);
            }
        }
        for _ in 0..20 {
            let mut turned = false;
            for t in &section.triangles {
                for k in 0..3 {
                    let (a, b) = (t[k].min(t[(k + 1) % 3]), t[k].max(t[(k + 1) % 3]));
                    let both = &around[&(a, b)];
                    let worst = |leaning: &Self| {
                        let shape = |i: &usize| {
                            leaning.shape(section, section.triangles[*i], [1; 3], height)
                        };
                        both.iter().map(shape).fold(f64::INFINITY, f64::min)
                    };
                    let before = worst(&leaning);
                    leaning.turn(a, b);
                    if worst(&leaning) > before + 1e-9 {
                        turned = true;
                    } else {
                        leaning.turn(a, b);
                    }
                }
            }
            if !turned {
                break;
            }
        }
        // One round three corners has no first one. The order of the numbers
        // never is.
        if section
            .triangles
            .iter()
            .any(|&t| leaning.first(t).is_none())
        {
            let sides = leaning.0.iter().map(|&(a, b)| (a.min(b), a.max(b)));
            leaning = Self(sides.collect());
        }
        leaning
    }

    fn turn(&mut self, a: u32, b: u32) {
        let (from, to) = if self.0.remove(&(a, b)) {
            (b, a)
        } else {
            self.0.remove(&(b, a));
            (a, b)
        };
        self.0.insert((from, to));
    }

    /// Whether the side leads from `a` to `b`.
    fn leads(&self, a: u32, b: u32) -> bool {
        self.0.contains(&(a, b))
    }

    /// The corner from which both sides lead away.
    fn first(&self, t: [u32; 3]) -> Option<usize> {
        (0..3).find(|&k| self.leads(t[k], t[(k + 1) % 3]) && self.leads(t[k], t[(k + 2) % 3]))
    }

    /// The tetrahedra of the prism over a triangle with these numbers of
    /// elements along its columns. Turned, the layer is upside down, and every
    /// side is divided the other way.
    pub fn prism(&self, t: [u32; 3], counts: [u32; 3], turned: bool) -> SmallVec<[[Corner; 4]; 6]> {
        let mut out: SmallVec<[[Corner; 4]; 6]> = if counts == [1; 3] {
            self.plain(t)
        } else {
            let mut at = [0; 3];
            let mut out = SmallVec::new();
            while let Some(k) = self.next(&t, &counts, &at) {
                let [a, b, c] = [0, 1, 2].map(|k| (t[k], at[k]));
                at[k] += 1;
                out.push([a, b, c, (t[k], at[k])]);
            }
            out
        };
        if turned {
            // Upside down it is the same prism with every side the other way,
            // and its elements have the wrong sign.
            let top = |v: u32| (0..3).find(|&k| t[k] == v).map_or(0, |k| counts[k]);
            for tet in &mut out {
                let [p, q, r, s] = tet.map(|(v, at)| (v, top(v) - at));
                *tet = [p, q, s, r];
            }
        }
        out
    }

    /// The column that goes up next, from where they are, if not all are at the
    /// top.
    fn next<const N: usize>(
        &self,
        columns: &[u32; N],
        counts: &[u32; N],
        at: &[u32; N],
    ) -> Option<usize> {
        let is_before = |k: usize, l: usize| {
            // Halfway to the next node, as parts of the height.
            let [low, high] = [[k, l], [l, k]].map(|[k, l]| (2 * at[k] + 1) * counts[l]);
            low < high || (low == high && self.leads(columns[l], columns[k]))
        };
        let open = |k: &usize| at[*k] < counts[*k];
        let mut first = (0..N).filter(open);
        let is_first = |k: &usize| {
            let mut others = (0..N).filter(open).filter(|l| l != k);
            others.all(|l| is_before(*k, l))
        };
        first.clone().find(is_first).or_else(|| first.next())
    }

    /// The triangles on the face over a side of the section.
    pub fn wall(
        &self,
        [a, b]: [u32; 2],
        counts: [u32; 2],
        turned: bool,
    ) -> SmallVec<[[Corner; 3]; 4]> {
        if counts == [1; 2] {
            return if self.leads(a, b) == turned {
                smallvec![[(a, 0), (b, 0), (a, 1)], [(b, 0), (b, 1), (a, 1)]]
            } else {
                smallvec![[(a, 0), (b, 0), (b, 1)], [(a, 0), (b, 1), (a, 1)]]
            };
        }
        let mut at = [0; 2];
        let mut out: SmallVec<[[Corner; 3]; 4]> = SmallVec::new();
        while let Some(k) = self.next(&[a, b], &counts, &at) {
            let [p, q] = [(a, at[0]), (b, at[1])];
            at[k] += 1;
            out.push([p, q, ([a, b][k], at[k])]);
        }
        if turned {
            for t in &mut out {
                let [p, q, r] = t.map(|(v, at)| (v, counts[usize::from(v == b)] - at));
                *t = [p, r, q];
            }
        }
        out
    }

    /// The three tetrahedra of a prism with one element along each column.
    fn plain(&self, t: [u32; 3]) -> SmallVec<[[Corner; 4]; 6]> {
        let first = self.first(t).unwrap_or(0);
        let [a, b, c] = [t[first], t[(first + 1) % 3], t[(first + 2) % 3]];
        if self.leads(b, c) {
            smallvec![
                [(a, 0), (b, 0), (c, 0), (c, 1)],
                [(a, 0), (b, 0), (c, 1), (b, 1)],
                [(a, 0), (a, 1), (b, 1), (c, 1)],
            ]
        } else {
            smallvec![
                [(a, 0), (b, 0), (c, 0), (b, 1)],
                [(a, 0), (c, 0), (c, 1), (b, 1)],
                [(a, 0), (a, 1), (b, 1), (c, 1)],
            ]
        }
    }

    /// The lowest SICN in the prism over a triangle, and nothing good if its
    /// sides lead round and round.
    pub fn shape(&self, section: &Section, t: [u32; 3], counts: [u32; 3], height: f64) -> f64 {
        if self.first(t).is_none() {
            return -1.0;
        }
        let at = |(v, up): Corner| {
            let [x, y] = section.places[v as usize];
            let count = (0..3).find(|&k| t[k] == v).map_or(1, |k| counts[k]);
            Point3::new(x, y, height * f64::from(up) / f64::from(count))
        };
        let shapes = self.prism(t, counts, false).into_iter();
        shapes
            .map(|tet| sicn(tet.map(at)))
            .fold(f64::INFINITY, f64::min)
    }
}

#[cfg(test)]
mod tests {
    use openfea_tetra::math::orient3d;

    use super::*;

    #[test]
    fn a_prism_is_filled_whichever_way_its_sides_lead() {
        let places = vec![[0.0, 0.0], [1.0, 0.1], [0.3, 0.8]];
        let t = [0, 1, 2];
        let section = Section {
            places: places.clone(),
            triangles: vec![t],
        };
        let mut found = 0;
        for ways in 0..8 {
            let way = |k: u32| {
                let ends = (k, (k + 1) % 3);
                if ways >> k & 1 == 0 {
                    ends
                } else {
                    (ends.1, ends.0)
                }
            };
            let leaning = Leaning((0..3).map(way).collect());
            if leaning.first(t).is_none() {
                continue;
            }
            found += 1;
            for turned in [false, true] {
                let prism = leaning.prism(t, [1; 3], turned);
                let volume = |tet: &[Corner; 4]| {
                    let [a, b, c, d] = tet.map(|(v, up)| {
                        let [x, y] = places[v as usize];
                        Point3::new(x, y, 2.0 * f64::from(up))
                    });
                    assert!(orient3d(a, b, c, d) > 0.0);
                    (b - a).cross(c - a).dot(d - a) / 6.0
                };
                // Half of 1.0 x 0.8 - 0.3 x 0.1, times the height.
                assert!((prism.iter().map(volume).sum::<f64>() - 0.77).abs() < 1e-12);
                for tet in prism {
                    for (v, _) in tet.iter().filter(|c| c.1 == 0) {
                        for (w, _) in tet.iter().filter(|c| c.1 == 1 && c.0 != *v) {
                            assert_ne!(leaning.leads(*v, *w), turned);
                        }
                    }
                }
            }
        }
        assert_eq!(found, 6);
        assert!(Leaning::new(&section, 5.0).first(t).is_some());
    }

    /// Two prisms with a side in common, with one to three elements along each
    /// column: every face of an element is one of another, or is outside.
    #[test]
    fn prisms_with_several_elements_along_a_column_fit_together() {
        let places = [[0.0, 0.0], [1.0, 0.1], [0.3, 0.8], [1.2, 0.9]];
        let section = Section {
            places: places.to_vec(),
            triangles: vec![[0, 1, 2], [1, 3, 2]],
        };
        let leaning = Leaning::new(&section, 2.0);
        let outside = [[0, 1], [1, 3], [3, 2], [2, 0]];
        let area = 0.5 * (0.77 + 0.7);
        for number in 0..81_u32 {
            let counts = [0, 1, 2, 3].map(|k| number / 3_u32.pow(k) % 3 + 1);
            for turned in [false, true] {
                let mut faces: HashMap<[Corner; 3], i32> = HashMap::default();
                let mut add = |mut face: [Corner; 3], sign: i32| {
                    // The smallest first; what is left tells the side.
                    let least = (0..3).min_by_key(|&k| face[k]).unwrap_or(0);
                    face.rotate_left(least);
                    let sign = if face[1] < face[2] { sign } else { -sign };
                    face[1..].sort_unstable();
                    *faces.entry(face).or_default() += sign;
                };
                let mut volume = 0.0;
                for t in &section.triangles {
                    let own = t.map(|v| counts[v as usize]);
                    let prism = leaning.prism(*t, own, turned);
                    assert_eq!(prism.len() as u32, own.iter().sum::<u32>());
                    for tet in prism {
                        let [a, b, c, d] = tet.map(|(v, up)| {
                            let [x, y] = places[v as usize];
                            let part = f64::from(up) / f64::from(counts[v as usize]);
                            Point3::new(x, y, 2.0 * part)
                        });
                        assert!(orient3d(a, b, c, d) > 0.0);
                        volume += (b - a).cross(c - a).dot(d - a) / 6.0;
                        let [a, b, c, d] = tet;
                        for face in [[a, c, b], [a, b, d], [b, c, d], [c, a, d]] {
                            add(face, 1);
                        }
                    }
                    add(t.map(|v| (v, 0)), 1);
                    let [a, b, c] = t.map(|v| (v, counts[v as usize]));
                    add([a, c, b], 1);
                }
                for [a, b] in outside {
                    let own = [a, b].map(|v| counts[v as usize]);
                    for [p, q, r] in leaning.wall([a, b], own, turned) {
                        add([p, r, q], 1);
                    }
                }
                assert!((volume - 2.0 * area).abs() < 1e-12);
                assert!(faces.values().all(|&n| n == 0), "{counts:?} {turned}");
            }
        }
    }
}
