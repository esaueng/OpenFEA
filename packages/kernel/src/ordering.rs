//! Fill-reducing orderings.
//!
//! Large graphs use multilevel nested dissection: coarsen by heavy-edge
//! matching, find a vertex separator on the coarsest graph, then project it
//! back while refining with two-sided node Fiduccia-Mattheyses passes. Graphs
//! small enough to be leaves are ordered by minimum external degree.
//!
//! Everything is deterministic: tie-breaking uses a fixed-seed generator so a
//! model always produces the same factor and the same rounding.

use crate::graph::Graph;
use std::collections::BinaryHeap;

/// Subgraphs at or below this vertex count are ordered by minimum degree.
const DISSECTION_LEAF: usize = 96;
/// Coarsening stops at this size; the initial separator is found there.
const COARSEST_VERTICES: usize = 120;
/// A side may hold at most this fraction of the total weight.
const MAX_SIDE_FRACTION: f64 = 0.62;
const INITIAL_TRIES: usize = 8;
const REFINEMENT_PASSES: usize = 6;

const SEPARATOR: u8 = 2;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        // xorshift64*
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, bound: usize) -> usize {
        ((self.next() >> 32) as usize) % bound.max(1)
    }
}

/// Returns `order` with `order[new] = old`.
pub fn nested_dissection(graph: &Graph) -> Vec<u32> {
    let mut order = vec![0u32; graph.len()];
    if graph.is_empty() {
        return order;
    }
    let ids: Vec<u32> = (0..graph.len() as u32).collect();
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    dissect(graph.clone(), ids, &mut order, &mut rng);
    order
}

fn dissect(graph: Graph, ids: Vec<u32>, order: &mut [u32], rng: &mut Rng) {
    let mut stack = vec![(graph, ids, 0usize)];
    while let Some((graph, ids, base)) = stack.pop() {
        let count = graph.len();
        if count == 0 {
            continue;
        }
        if count <= DISSECTION_LEAF {
            for (position, local) in minimum_degree(&graph).into_iter().enumerate() {
                order[base + position] = ids[local as usize];
            }
            continue;
        }
        // The top separators dominate the factor's cost, so spend more on them.
        let tries = if count * 40 > order.len() { 4 } else { 1 };
        let part = (0..tries)
            .map(|_| {
                let part = vertex_separator(&graph, rng);
                (separator_cost(&graph, &part), part)
            })
            .min_by_key(|(cost, _)| *cost)
            .map(|(_, part)| part)
            .unwrap_or_default();
        let mut sizes = [0usize; 3];
        for &side in &part {
            sizes[side as usize] += 1;
        }
        if sizes[0] == 0 || sizes[1] == 0 {
            // No useful separator (for example a near-complete graph).
            for (position, local) in minimum_degree(&graph).into_iter().enumerate() {
                order[base + position] = ids[local as usize];
            }
            continue;
        }
        let mut position = base + sizes[0] + sizes[1];
        for vertex in 0..count {
            if part[vertex] == SEPARATOR {
                order[position] = ids[vertex];
                position += 1;
            }
        }
        let (left, left_ids) = subgraph(&graph, &ids, &part, 0);
        let (right, right_ids) = subgraph(&graph, &ids, &part, 1);
        drop(graph);
        stack.push((right, right_ids, base + sizes[0]));
        stack.push((left, left_ids, base));
    }
}

/// Separator weight first, then imbalance.
fn separator_cost(graph: &Graph, part: &[u8]) -> (i64, i64) {
    let weights = part_weights(graph, part);
    (weights[2], (weights[0] - weights[1]).abs())
}

fn subgraph(graph: &Graph, ids: &[u32], part: &[u8], side: u8) -> (Graph, Vec<u32>) {
    let mut local = vec![u32::MAX; graph.len()];
    let mut members = Vec::new();
    for vertex in 0..graph.len() {
        if part[vertex] == side {
            local[vertex] = members.len() as u32;
            members.push(vertex);
        }
    }
    let mut out = Graph {
        offsets: Vec::with_capacity(members.len() + 1),
        ..Graph::default()
    };
    out.offsets.push(0);
    let mut out_ids = Vec::with_capacity(members.len());
    for &vertex in &members {
        for edge in graph.range(vertex) {
            let other = local[graph.neighbors[edge] as usize];
            if other != u32::MAX {
                out.neighbors.push(other);
                out.edge_weight.push(graph.edge_weight[edge]);
            }
        }
        out.offsets.push(out.neighbors.len() as u32);
        out.vertex_weight.push(graph.vertex_weight[vertex]);
        out_ids.push(ids[vertex]);
    }
    (out, out_ids)
}

fn vertex_separator(graph: &Graph, rng: &mut Rng) -> Vec<u8> {
    // Coarsen.
    let mut levels: Vec<(Graph, Vec<u32>)> = Vec::new();
    let mut current = graph.clone();
    let max_vertex_weight =
        ((graph.total_weight() as f64) * 1.5 / COARSEST_VERTICES as f64).max(1.0) as u32 + 1;
    while current.len() > COARSEST_VERTICES {
        let (coarse, map) = coarsen(&current, max_vertex_weight, rng);
        if coarse.len() as f64 > 0.95 * current.len() as f64 {
            break;
        }
        levels.push((current, map));
        current = coarse;
    }

    let mut part = initial_separator(&current, rng);
    while let Some((fine, map)) = levels.pop() {
        let mut projected = vec![0u8; fine.len()];
        for vertex in 0..fine.len() {
            projected[vertex] = part[map[vertex] as usize];
        }
        part = projected;
        refine(&fine, &mut part, REFINEMENT_PASSES, rng);
        current = fine;
    }
    let _ = current;
    part
}

fn coarsen(graph: &Graph, max_vertex_weight: u32, rng: &mut Rng) -> (Graph, Vec<u32>) {
    let count = graph.len();
    let mut visit: Vec<u32> = (0..count as u32).collect();
    for index in (1..count).rev() {
        visit.swap(index, rng.below(index + 1));
    }
    let mut mate = vec![u32::MAX; count];
    let mut map = vec![0u32; count];
    let mut coarse_count = 0u32;
    let mut representatives = Vec::with_capacity(count / 2 + 1);
    for &vertex in &visit {
        let vertex = vertex as usize;
        if mate[vertex] != u32::MAX {
            continue;
        }
        let mut best = vertex;
        let mut best_weight = 0u32;
        for edge in graph.range(vertex) {
            let other = graph.neighbors[edge] as usize;
            if mate[other] == u32::MAX
                && other != vertex
                && graph.edge_weight[edge] > best_weight
                && graph.vertex_weight[vertex] + graph.vertex_weight[other] <= max_vertex_weight
            {
                best = other;
                best_weight = graph.edge_weight[edge];
            }
        }
        mate[vertex] = best as u32;
        mate[best] = vertex as u32;
        map[vertex] = coarse_count;
        map[best] = coarse_count;
        representatives.push(vertex as u32);
        coarse_count += 1;
    }

    let mut slot = vec![u32::MAX; coarse_count as usize];
    let mut coarse = Graph {
        offsets: Vec::with_capacity(coarse_count as usize + 1),
        neighbors: Vec::with_capacity(graph.neighbors.len() / 2),
        vertex_weight: Vec::with_capacity(coarse_count as usize),
        edge_weight: Vec::with_capacity(graph.neighbors.len() / 2),
    };
    coarse.offsets.push(0);
    for (index, &first) in representatives.iter().enumerate() {
        let first = first as usize;
        let second = mate[first] as usize;
        let start = coarse.neighbors.len();
        let mut weight = graph.vertex_weight[first];
        let members = if second != first {
            weight += graph.vertex_weight[second];
            [Some(first), Some(second)]
        } else {
            [Some(first), None]
        };
        for member in members.into_iter().flatten() {
            for edge in graph.range(member) {
                let target = map[graph.neighbors[edge] as usize];
                if target as usize == index {
                    continue;
                }
                let existing = slot[target as usize];
                if existing != u32::MAX && existing as usize >= start {
                    coarse.edge_weight[existing as usize] += graph.edge_weight[edge];
                } else {
                    slot[target as usize] = coarse.neighbors.len() as u32;
                    coarse.neighbors.push(target);
                    coarse.edge_weight.push(graph.edge_weight[edge]);
                }
            }
        }
        coarse.vertex_weight.push(weight);
        coarse.offsets.push(coarse.neighbors.len() as u32);
    }
    (coarse, map)
}

fn part_weights(graph: &Graph, part: &[u8]) -> [i64; 3] {
    let mut weights = [0i64; 3];
    for (vertex, &side) in part.iter().enumerate() {
        weights[side as usize] += graph.vertex_weight[vertex] as i64;
    }
    weights
}

fn initial_separator(graph: &Graph, rng: &mut Rng) -> Vec<u8> {
    let count = graph.len();
    let total = graph.total_weight() as i64;
    let mut best: Option<(i64, i64, Vec<u8>)> = None;
    for _ in 0..INITIAL_TRIES {
        // Grow side 0 breadth-first from a random seed until it holds half the weight.
        let mut part = vec![1u8; count];
        let mut queue = std::collections::VecDeque::new();
        let mut queued = vec![false; count];
        let mut weight = 0i64;
        let seed = rng.below(count);
        queue.push_back(seed as u32);
        queued[seed] = true;
        let mut scan = 0usize;
        while weight * 2 < total {
            let vertex = match queue.pop_front() {
                Some(vertex) => vertex as usize,
                None => {
                    while scan < count && queued[scan] {
                        scan += 1;
                    }
                    if scan == count {
                        break;
                    }
                    queued[scan] = true;
                    scan
                }
            };
            part[vertex] = 0;
            weight += graph.vertex_weight[vertex] as i64;
            for &other in graph.adjacent(vertex) {
                if !queued[other as usize] {
                    queued[other as usize] = true;
                    queue.push_back(other);
                }
            }
        }
        // The lighter edge boundary becomes the starting separator.
        let mut boundary = [0i64; 2];
        for vertex in 0..count {
            let side = part[vertex];
            if graph
                .adjacent(vertex)
                .iter()
                .any(|&other| part[other as usize] == 1 - side)
            {
                boundary[side as usize] += graph.vertex_weight[vertex] as i64;
            }
        }
        let chosen = if boundary[0] <= boundary[1] { 0u8 } else { 1u8 };
        let original = part.clone();
        for vertex in 0..count {
            if original[vertex] == chosen
                && graph
                    .adjacent(vertex)
                    .iter()
                    .any(|&other| original[other as usize] == 1 - chosen)
            {
                part[vertex] = SEPARATOR;
            }
        }
        refine(graph, &mut part, REFINEMENT_PASSES, rng);
        let weights = part_weights(graph, &part);
        let imbalance = (weights[0] - weights[1]).abs();
        let penalty = if weights[0] == 0 || weights[1] == 0 {
            total
        } else {
            0
        };
        let key = (weights[2] + penalty, imbalance);
        if best.as_ref().is_none_or(|(w, i, _)| key < (*w, *i)) {
            best = Some((key.0, key.1, part));
        }
    }
    best.map(|(_, _, part)| part)
        .unwrap_or_else(|| vec![0; count])
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Candidate {
    gain: i64,
    tie: u32,
    vertex: u32,
}

/// Two-sided node Fiduccia-Mattheyses refinement of a vertex separator.
///
/// Moving separator vertex `v` to side `p` pulls its neighbours on the other
/// side into the separator, so its gain is `w(v) - w(neighbours on 1-p)`.
fn refine(graph: &Graph, part: &mut [u8], passes: usize, rng: &mut Rng) {
    let count = graph.len();
    let mut weights = part_weights(graph, part);
    let total = weights[0] + weights[1] + weights[2];
    let limit = ((total as f64) * MAX_SIDE_FRACTION).ceil() as i64;
    let mut side_weight = vec![[0i64; 2]; count];
    let mut locked = vec![false; count];
    let mut touched: Vec<u32> = Vec::new();

    let degrees = |vertex: usize, part: &[u8]| -> [i64; 2] {
        let mut sums = [0i64; 2];
        for &other in graph.adjacent(vertex) {
            let side = part[other as usize];
            if side != SEPARATOR {
                sums[side as usize] += graph.vertex_weight[other as usize] as i64;
            }
        }
        sums
    };

    for _ in 0..passes {
        let mut heaps = [BinaryHeap::new(), BinaryHeap::new()];
        let mut separator_count = 0usize;
        for vertex in 0..count {
            if part[vertex] != SEPARATOR {
                continue;
            }
            separator_count += 1;
            let sums = degrees(vertex, part);
            side_weight[vertex] = sums;
            for to in 0..2usize {
                heaps[to].push(Candidate {
                    gain: graph.vertex_weight[vertex] as i64 - sums[1 - to],
                    tie: rng.next() as u32,
                    vertex: vertex as u32,
                });
            }
        }
        if separator_count == 0 {
            break;
        }

        let start_key = (weights[2], (weights[0] - weights[1]).abs());
        let mut best_key = start_key;
        // Log of (vertex, previous part) so the pass can roll back to its best state.
        let mut log: Vec<(u32, u8)> = Vec::new();
        let mut best_length = 0usize;
        let mut moves_since_best = 0usize;
        let patience = (separator_count / 2).clamp(24, 400);

        loop {
            // Discard stale heap entries, then compare the two tops.
            for to in 0..2usize {
                while let Some(top) = heaps[to].peek() {
                    let vertex = top.vertex as usize;
                    let gain = graph.vertex_weight[vertex] as i64 - side_weight[vertex][1 - to];
                    if part[vertex] != SEPARATOR
                        || locked[vertex]
                        || gain != top.gain
                        || weights[to] + graph.vertex_weight[vertex] as i64 > limit
                    {
                        heaps[to].pop();
                    } else {
                        break;
                    }
                }
            }
            let gains = [
                heaps[0].peek().map(|c| c.gain),
                heaps[1].peek().map(|c| c.gain),
            ];
            let to = match gains {
                [None, None] => break,
                [Some(_), None] => 0,
                [None, Some(_)] => 1,
                [Some(a), Some(b)] => {
                    if a > b || (a == b && weights[0] <= weights[1]) {
                        0
                    } else {
                        1
                    }
                }
            };
            let from = 1 - to;
            let vertex = heaps[to].pop().unwrap().vertex as usize;
            log.push((vertex as u32, SEPARATOR));
            part[vertex] = to as u8;
            locked[vertex] = true;
            touched.push(vertex as u32);
            let own_weight = graph.vertex_weight[vertex] as i64;
            weights[SEPARATOR as usize] -= own_weight;
            weights[to] += own_weight;
            for &other in graph.adjacent(vertex) {
                let other = other as usize;
                if part[other] == SEPARATOR {
                    side_weight[other][to] += own_weight;
                    if !locked[other] {
                        heaps[from].push(Candidate {
                            gain: graph.vertex_weight[other] as i64 - side_weight[other][to],
                            tie: rng.next() as u32,
                            vertex: other as u32,
                        });
                    }
                } else if part[other] as usize == from {
                    log.push((other as u32, from as u8));
                    part[other] = SEPARATOR;
                    let pulled = graph.vertex_weight[other] as i64;
                    weights[from] -= pulled;
                    weights[SEPARATOR as usize] += pulled;
                    side_weight[other] = degrees(other, part);
                    for &next in graph.adjacent(other) {
                        let next = next as usize;
                        if part[next] == SEPARATOR && next != other {
                            side_weight[next][from] -= pulled;
                            if !locked[next] {
                                heaps[to].push(Candidate {
                                    gain: graph.vertex_weight[next] as i64
                                        - side_weight[next][from],
                                    tie: rng.next() as u32,
                                    vertex: next as u32,
                                });
                            }
                        }
                    }
                    if !locked[other] {
                        for side in 0..2usize {
                            heaps[side].push(Candidate {
                                gain: pulled - side_weight[other][1 - side],
                                tie: rng.next() as u32,
                                vertex: other as u32,
                            });
                        }
                    }
                }
            }
            let key = (weights[2], (weights[0] - weights[1]).abs());
            if key < best_key && weights[0] > 0 && weights[1] > 0 {
                best_key = key;
                best_length = log.len();
                moves_since_best = 0;
            } else {
                moves_since_best += 1;
                if moves_since_best > patience {
                    break;
                }
            }
        }

        for &(vertex, previous) in log[best_length..].iter().rev() {
            let vertex = vertex as usize;
            let weight = graph.vertex_weight[vertex] as i64;
            weights[part[vertex] as usize] -= weight;
            weights[previous as usize] += weight;
            part[vertex] = previous;
        }
        for vertex in touched.drain(..) {
            locked[vertex as usize] = false;
        }
        if best_key >= start_key {
            break;
        }
    }
}

/// Minimum external degree on a quotient graph. Intended for small graphs.
pub fn minimum_degree(graph: &Graph) -> Vec<u32> {
    let count = graph.len();
    let mut variables: Vec<Vec<u32>> = (0..count).map(|v| graph.adjacent(v).to_vec()).collect();
    let mut elements_of: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut element_members: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut eliminated = vec![false; count];
    let mut absorbed = vec![false; count];
    let mut degree: Vec<u64> = (0..count)
        .map(|v| {
            graph
                .adjacent(v)
                .iter()
                .map(|&u| graph.vertex_weight[u as usize] as u64)
                .sum()
        })
        .collect();
    let mut marker = vec![0u32; count];
    let mut stamp = 0u32;
    let mut heap: BinaryHeap<std::cmp::Reverse<(u64, u32)>> = (0..count)
        .map(|v| std::cmp::Reverse((degree[v], v as u32)))
        .collect();
    let mut order = Vec::with_capacity(count);

    while let Some(std::cmp::Reverse((value, pivot))) = heap.pop() {
        let pivot = pivot as usize;
        if eliminated[pivot] || value != degree[pivot] {
            continue;
        }
        eliminated[pivot] = true;
        order.push(pivot as u32);

        // Form the new element: neighbours through variables and old elements.
        stamp += 1;
        marker[pivot] = stamp;
        let mut members = Vec::new();
        for &other in &variables[pivot] {
            if !eliminated[other as usize] && marker[other as usize] != stamp {
                marker[other as usize] = stamp;
                members.push(other);
            }
        }
        for &element in &elements_of[pivot] {
            if absorbed[element as usize] {
                continue;
            }
            for &other in &element_members[element as usize] {
                if !eliminated[other as usize] && marker[other as usize] != stamp {
                    marker[other as usize] = stamp;
                    members.push(other);
                }
            }
            absorbed[element as usize] = true;
            element_members[element as usize] = Vec::new();
        }
        variables[pivot] = Vec::new();
        elements_of[pivot] = Vec::new();

        // Edges inside the new element are now represented by it.
        for &member in &members {
            let member = member as usize;
            let list = std::mem::take(&mut variables[member]);
            variables[member] = list
                .into_iter()
                .filter(|&u| !eliminated[u as usize] && marker[u as usize] != stamp)
                .collect();
            elements_of[member].retain(|&e| !absorbed[e as usize]);
            elements_of[member].push(pivot as u32);
        }
        element_members[pivot] = members;

        for index in 0..element_members[pivot].len() {
            let member = element_members[pivot][index] as usize;
            stamp += 1;
            marker[member] = stamp;
            let mut sum = 0u64;
            for &other in &variables[member] {
                if marker[other as usize] != stamp {
                    marker[other as usize] = stamp;
                    sum += graph.vertex_weight[other as usize] as u64;
                }
            }
            for &element in &elements_of[member] {
                for &other in &element_members[element as usize] {
                    if !eliminated[other as usize] && marker[other as usize] != stamp {
                        marker[other as usize] = stamp;
                        sum += graph.vertex_weight[other as usize] as u64;
                    }
                }
            }
            degree[member] = sum;
            heap.push(std::cmp::Reverse((sum, member as u32)));
        }
    }
    order
}
