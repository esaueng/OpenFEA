//! A small box tree over triangles, for overlap queries.

use openfea_tetra::math::Point3;

const LEAF: usize = 6;

/// A box along the axes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Box3 {
    /// Lowest corner.
    pub min: Point3,
    /// Highest corner.
    pub max: Point3,
}

impl Box3 {
    /// The smallest box around both.
    #[must_use]
    pub fn union(self, other: Self) -> Self {
        let pick = |f: fn(f64, f64) -> f64, a: Point3, b: Point3| {
            Point3(std::array::from_fn(|i| f(a.0[i], b.0[i])))
        };
        Self {
            min: pick(f64::min, self.min, other.min),
            max: pick(f64::max, self.max, other.max),
        }
    }

    /// Whether the boxes overlap or touch.
    #[inline]
    #[must_use]
    pub fn intersects(self, other: Self) -> bool {
        (0..3).all(|i| self.min.0[i] <= other.max.0[i] && self.max.0[i] >= other.min.0[i])
    }

    /// Whether the line from `a` to `b` meets the box made a little larger:
    /// no plane along the sides of the box or along the line and one of them
    /// separates the two.
    fn meets_line(self, a: Point3, b: Point3) -> bool {
        let half = (b - a) * 0.5;
        let away = (a + half) - (self.min + (self.max - self.min) * 0.5);
        let size = (self.max - self.min) * 0.5;
        let (d, w) = (away.0, half.0);
        let slack = 1e-8 * (0..3).map(|k| size.0[k] + w[k].abs()).sum::<f64>();
        let e = size.0.map(|x| x + slack);
        (0..3).all(|k| {
            let (i, j) = ((k + 1) % 3, (k + 2) % 3);
            d[k].abs() <= e[k] + w[k].abs()
                && (d[i] * w[j] - d[j] * w[i]).abs() <= e[i] * w[j].abs() + e[j] * w[i].abs()
        })
    }
}

/// Balanced binary tree of boxes, split at the median centre.
#[derive(Debug)]
pub struct BoxTree {
    boxes: Vec<Box3>,
    order: Vec<u32>,
    nodes: Vec<Node>,
}

#[derive(Debug, Clone, Copy)]
struct Node {
    bounds: Box3,
    first: u32,
    count: u32,
    /// Right child; the left one follows its parent. Zero for a leaf.
    right: u32,
}

impl BoxTree {
    /// Build a tree; queries report positions in `boxes`.
    #[must_use]
    pub fn new(boxes: Vec<Box3>) -> Self {
        let mut tree = Self {
            order: (0..boxes.len() as u32).collect(),
            nodes: Vec::with_capacity(boxes.len() / 2),
            boxes,
        };
        if !tree.boxes.is_empty() {
            tree.build(0, tree.boxes.len());
        }
        tree
    }

    fn build(&mut self, first: usize, count: usize) -> usize {
        let range = first..first + count;
        let mut bounds = self.boxes[self.order[first] as usize];
        for &i in &self.order[range.clone()] {
            bounds = bounds.union(self.boxes[i as usize]);
        }
        let index = self.nodes.len();
        self.nodes.push(Node {
            bounds,
            first: first as u32,
            count: count as u32,
            right: 0,
        });
        if count > LEAF {
            let span = bounds.max - bounds.min;
            let axis = (0..3)
                .max_by(|&a, &b| span.0[a].total_cmp(&span.0[b]))
                .unwrap_or(0);
            let half = count / 2;
            let boxes = &self.boxes;
            let centre = |i: u32| boxes[i as usize].min.0[axis] + boxes[i as usize].max.0[axis];
            // The index breaks ties, so the tree depends on the input alone.
            self.order[range].select_nth_unstable_by(half, |&a, &b| {
                centre(a).total_cmp(&centre(b)).then(a.cmp(&b))
            });
            self.build(first, half);
            let right = self.build(first + half, count - half);
            self.nodes[index].right = right as u32;
        }
        index
    }

    /// The box around all, which nothing overlaps if there are none.
    #[must_use]
    pub fn bounds(&self) -> Box3 {
        self.nodes
            .first()
            .map_or_else(|| box_around([]), |n| n.bounds)
    }

    /// Call `visit` with every box that overlaps `test`.
    pub fn visit(&self, test: Box3, visit: impl FnMut(u32)) {
        self.visit_where(|b| b.intersects(test), visit);
    }

    /// Call `visit` with every box that the line from `a` to `b` meets, and
    /// with those it just misses.
    pub fn visit_line(&self, a: Point3, b: Point3, visit: impl FnMut(u32)) {
        self.visit_where(|bounds| bounds.meets_line(a, b), visit);
    }

    fn visit_where(&self, near: impl Fn(Box3) -> bool, mut visit: impl FnMut(u32)) {
        if self.nodes.is_empty() {
            return;
        }
        let mut stack = [0_u32; 64];
        let mut top = 1;
        while top > 0 {
            top -= 1;
            let at = stack[top];
            let node = &self.nodes[at as usize];
            if !near(node.bounds) {
                continue;
            }
            if node.right == 0 {
                for &i in &self.order[node.first as usize..(node.first + node.count) as usize] {
                    if near(self.boxes[i as usize]) {
                        visit(i);
                    }
                }
            } else {
                stack[top] = node.right;
                stack[top + 1] = at + 1;
                top += 2;
            }
        }
    }
}

/// Box around some points.
#[must_use]
pub fn box_around<const N: usize>(points: [Point3; N]) -> Box3 {
    let nothing = Box3 {
        min: Point3([f64::INFINITY; 3]),
        max: Point3([f64::NEG_INFINITY; 3]),
    };
    points
        .into_iter()
        .fold(nothing, |all, p| all.union(Box3 { min: p, max: p }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use openfea_tetra::math::Vec3;

    #[test]
    fn finds_what_a_full_scan_finds() {
        let frac = |x: f64| x - x.floor();
        let boxes: Vec<Box3> = (0..400_u32)
            .map(|i| {
                let f = f64::from(i);
                let min = Point3::new(
                    20.0 * frac(f * 0.7549),
                    20.0 * frac(f * 0.5698),
                    20.0 * frac(f * 0.3247),
                );
                let size = 3.0 * frac(f * 0.618);
                Box3 {
                    min,
                    max: min + Vec3::new(size, 1.0, size),
                }
            })
            .collect();
        let tree = BoxTree::new(boxes.clone());
        for test in boxes.iter().step_by(7) {
            let mut found = Vec::new();
            tree.visit(*test, |i| found.push(i));
            found.sort_unstable();
            let all: Vec<u32> = (0..400)
                .filter(|&i| boxes[i as usize].intersects(*test))
                .collect();
            assert_eq!(found, all);
        }
    }
}
