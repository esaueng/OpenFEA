//! Symbolic analysis: elimination tree, column counts, supernodes and the
//! static update schedule of the supernodal LDLᵀ factorization.

use crate::graph::Graph;
use crate::ordering::nested_dissection;
use crate::pattern::{check_symmetric, OneSided};

pub const NONE: u32 = u32::MAX;
/// Supernodes wider than this are split, so a panel's packed rows stay in L1
/// and its diagonal block stays in L2.
pub const MAX_PANEL_COLUMNS: usize = 128;
/// SIMD row-group height of the packed factor storage.
pub const GROUP: usize = 4;

#[inline]
pub fn round_up(value: usize) -> usize {
    (value + GROUP - 1) & !(GROUP - 1)
}

/// One update of a target panel by an earlier (descendant) panel.
#[derive(Clone, Copy, Debug)]
pub struct Update {
    pub source: u32,
    /// Range within the source's sub-diagonal rows that lies in the target's columns.
    pub row_begin: u32,
    pub row_end: u32,
}

#[derive(Clone, Debug)]
pub struct Panel {
    /// First permuted unknown and one past the last.
    pub begin: u32,
    pub end: u32,
    /// Sub-diagonal rows are `row_index[rows_begin..rows_end]`.
    pub rows_begin: usize,
    pub rows_end: usize,
    /// Offset of the packed values.
    pub values: usize,
    pub parent: u32,
}

impl Panel {
    #[inline]
    pub fn columns(&self) -> usize {
        (self.end - self.begin) as usize
    }
    #[inline]
    pub fn sub_rows(&self) -> usize {
        self.rows_end - self.rows_begin
    }
    /// Stored rows: the diagonal block padded to a whole group, then the sub rows.
    #[inline]
    pub fn stored_len(&self) -> usize {
        (round_up(self.columns()) + round_up(self.sub_rows())) * round_up(self.columns())
    }
}

#[derive(Clone, Debug)]
pub struct Symbolic {
    pub unknowns: usize,
    /// `permutation[new] = old`.
    pub permutation: Vec<u32>,
    pub inverse: Vec<u32>,
    pub panels: Vec<Panel>,
    pub panel_of: Vec<u32>,
    pub row_index: Vec<u32>,
    pub updates_begin: Vec<u32>,
    pub updates: Vec<Update>,
    /// Scalars stored for L, including padding and relaxed zeros.
    pub stored_values: usize,
    /// Strict estimate of the entries in L.
    pub factor_entries: f64,
    pub factor_flops: f64,
    /// Work of updating and factoring each panel.
    pub panel_flops: Vec<f64>,
}

/// The pattern must have passed `check_pattern`.
pub fn analyze(
    row_offsets: &[u32],
    columns: &[u32],
    block_of: &[u32],
    block_count: usize,
) -> Result<Symbolic, OneSided> {
    let graph = Graph::from_blocks(row_offsets, columns, block_of, block_count);
    check_symmetric(&graph)?;
    let order = nested_dissection(&graph);
    Ok(analyze_ordered(&graph, order, block_of))
}

pub fn analyze_ordered(graph: &Graph, order: Vec<u32>, block_of: &[u32]) -> Symbolic {
    let count = graph.len();
    let unknowns = block_of.len();

    // Elimination tree of the first permutation, then postorder it.
    let (order, inverse, parent) = {
        let mut inverse = vec![0u32; count];
        for (new, &old) in order.iter().enumerate() {
            inverse[old as usize] = new as u32;
        }
        let parent = elimination_tree(graph, &order, &inverse);
        let counts = column_counts(graph, &order, &inverse, &parent);
        let post = postorder(&parent, &counts);
        let mut rank = vec![0u32; count];
        for (position, &node) in post.iter().enumerate() {
            rank[node as usize] = position as u32;
        }
        let new_order: Vec<u32> = post.iter().map(|&node| order[node as usize]).collect();
        let mut new_inverse = vec![0u32; count];
        for (new, &old) in new_order.iter().enumerate() {
            new_inverse[old as usize] = new as u32;
        }
        let new_parent: Vec<u32> = post
            .iter()
            .map(|&node| {
                let up = parent[node as usize];
                if up == NONE {
                    NONE
                } else {
                    rank[up as usize]
                }
            })
            .collect();
        (new_order, new_inverse, new_parent)
    };
    let counts = column_counts(graph, &order, &inverse, &parent);
    let weight: Vec<u64> = order
        .iter()
        .map(|&old| graph.vertex_weight[old as usize] as u64)
        .collect();

    // Scalar numbering that follows the block order.
    let mut block_begin = vec![0u32; count + 1];
    for block in 0..count {
        block_begin[block + 1] = block_begin[block] + weight[block] as u32;
    }
    let mut permutation = vec![0u32; unknowns];
    let mut inverse_unknown = vec![0u32; unknowns];
    {
        let mut cursor: Vec<u32> = block_begin[..count].to_vec();
        for unknown in 0..unknowns {
            let block = inverse[block_of[unknown] as usize] as usize;
            let new = cursor[block];
            cursor[block] += 1;
            permutation[new as usize] = unknown as u32;
            inverse_unknown[unknown] = new;
        }
    }

    // Maximal supernodes in block columns.
    let mut starts: Vec<u32> = Vec::new();
    for block in 0..count {
        let extends = block > 0
            && parent[block - 1] == block as u32
            && counts[block - 1] - weight[block - 1] == counts[block];
        if !extends {
            starts.push(block as u32);
        }
    }
    let supernodes = amalgamate(&starts, count, &parent, &counts, &weight);

    // Row structure of each supernode, in block indices.
    let super_count = supernodes.len();
    let mut super_of = vec![0u32; count];
    for (index, node) in supernodes.iter().enumerate() {
        for block in node.0..node.1 {
            super_of[block as usize] = index as u32;
        }
    }
    let mut children_head = vec![NONE; super_count];
    let mut children_next = vec![NONE; super_count];
    let mut block_rows: Vec<Vec<u32>> = vec![Vec::new(); super_count];
    let mut marker = vec![NONE; count];
    let mut panels: Vec<Panel> = Vec::new();
    let mut row_index: Vec<u32> = Vec::new();
    let mut panel_of = vec![0u32; unknowns];
    let mut stored_values = 0usize;
    let mut factor_entries = 0f64;
    let mut factor_flops = 0f64;

    for index in 0..super_count {
        let (first, last) = supernodes[index];
        let mut rows: Vec<u32> = Vec::new();
        for block in first..last {
            marker[block as usize] = index as u32;
        }
        for block in first..last {
            let old = order[block as usize] as usize;
            for &other in graph.adjacent(old) {
                let row = inverse[other as usize];
                if row >= last && marker[row as usize] != index as u32 {
                    marker[row as usize] = index as u32;
                    rows.push(row);
                }
            }
        }
        let mut child = children_head[index];
        while child != NONE {
            for &row in &block_rows[child as usize] {
                if row >= last && marker[row as usize] != index as u32 {
                    marker[row as usize] = index as u32;
                    rows.push(row);
                }
            }
            block_rows[child as usize] = Vec::new();
            child = children_next[child as usize];
        }
        rows.sort_unstable();
        if let Some(&row) = rows.first() {
            let up = super_of[row as usize] as usize;
            children_next[index] = children_head[up];
            children_head[up] = index as u32;
        }

        // Scalar row list: every column of the supernode, then its sub rows.
        // Each split panel uses the tail that follows its own columns.
        let list_begin = row_index.len();
        let column_begin = block_begin[first as usize];
        let column_end = block_begin[last as usize];
        row_index.extend(column_begin..column_end);
        for &block in &rows {
            row_index.extend(block_begin[block as usize]..block_begin[block as usize + 1]);
        }
        let list_end = row_index.len();
        let width = (column_end - column_begin) as usize;
        let pieces = width.div_ceil(MAX_PANEL_COLUMNS).max(1);
        // Even widths, rounded to a whole SIMD group except for the last piece.
        let step = round_up(width.div_ceil(pieces)).max(GROUP);
        let mut begin = 0usize;
        while begin < width {
            let end = (begin + step).min(width);
            let panel_index = panels.len() as u32;
            let panel = Panel {
                begin: column_begin + begin as u32,
                end: column_begin + end as u32,
                rows_begin: list_begin + end,
                rows_end: list_end,
                values: stored_values,
                parent: NONE,
            };
            for unknown in panel.begin..panel.end {
                panel_of[unknown as usize] = panel_index;
            }
            stored_values += panel.stored_len();
            let k = panel.columns() as f64;
            let m = panel.sub_rows() as f64;
            factor_entries += k * (k + 1.0) / 2.0 + k * m;
            factor_flops += k * k * k / 3.0 + k * k * m + k * m * m;
            panels.push(panel);
            begin = end;
        }
        block_rows[index] = rows;
    }

    // Static left-looking schedule: which panels update which.
    let panel_count = panels.len();
    let mut updates_begin = vec![0u32; panel_count + 1];
    let visit = |callback: &mut dyn FnMut(usize, Update)| {
        for (source, panel) in panels.iter().enumerate() {
            let rows = &row_index[panel.rows_begin..panel.rows_end];
            let mut begin = 0usize;
            while begin < rows.len() {
                let target = panel_of[rows[begin] as usize] as usize;
                let limit = panels[target].end;
                let mut end = begin + 1;
                while end < rows.len() && rows[end] < limit {
                    end += 1;
                }
                callback(
                    target,
                    Update {
                        source: source as u32,
                        row_begin: begin as u32,
                        row_end: end as u32,
                    },
                );
                begin = end;
            }
        }
    };
    visit(&mut |target, _| updates_begin[target + 1] += 1);
    for panel in 0..panel_count {
        updates_begin[panel + 1] += updates_begin[panel];
    }
    let mut cursor = updates_begin.clone();
    let mut panel_flops: Vec<f64> = panels
        .iter()
        .map(|panel| {
            let k = panel.columns() as f64;
            k * k * k / 3.0 + k * k * panel.sub_rows() as f64
        })
        .collect();
    let mut updates = vec![
        Update {
            source: 0,
            row_begin: 0,
            row_end: 0
        };
        updates_begin[panel_count] as usize
    ];
    visit(&mut |target, update| {
        updates[cursor[target] as usize] = update;
        cursor[target] += 1;
        let source = &panels[update.source as usize];
        let width = (update.row_end - update.row_begin) as f64;
        let height = (source.sub_rows() - update.row_begin as usize) as f64;
        panel_flops[target] += 2.0 * source.columns() as f64 * width * (height - width / 2.0);
    });
    for index in 0..panel_count {
        let panel = &panels[index];
        if panel.rows_begin < panel.rows_end {
            let up = panel_of[row_index[panel.rows_begin] as usize];
            panels[index].parent = up;
        }
    }

    Symbolic {
        unknowns,
        permutation,
        inverse: inverse_unknown,
        panels,
        panel_of,
        row_index,
        updates_begin,
        updates,
        stored_values,
        factor_entries,
        factor_flops,
        panel_flops,
    }
}

fn elimination_tree(graph: &Graph, order: &[u32], inverse: &[u32]) -> Vec<u32> {
    let count = order.len();
    let mut parent = vec![NONE; count];
    let mut ancestor = vec![NONE; count];
    for column in 0..count {
        for &other in graph.adjacent(order[column] as usize) {
            let mut node = inverse[other as usize];
            while node != NONE && (node as usize) < column {
                let next = ancestor[node as usize];
                ancestor[node as usize] = column as u32;
                if next == NONE {
                    parent[node as usize] = column as u32;
                }
                node = next;
            }
        }
    }
    parent
}

/// Depth-first postorder. The child with the longest column is visited last so
/// it sits next to its parent and can be amalgamated with it.
fn postorder(parent: &[u32], counts: &[u64]) -> Vec<u32> {
    let count = parent.len();
    let mut children: Vec<u32> = (0..count as u32).collect();
    // Ascending by count, pushed to list heads, so heads hold the largest child.
    children.sort_by_key(|&node| (counts[node as usize], node));
    let mut head = vec![NONE; count];
    let mut next = vec![NONE; count];
    let mut roots = Vec::new();
    for &node in &children {
        let up = parent[node as usize];
        if up == NONE {
            roots.push(node);
        } else {
            next[node as usize] = head[up as usize];
            head[up as usize] = node;
        }
    }
    // Emit in reverse: parent, largest child first; reversing gives a postorder
    // whose largest child is last.
    let mut reversed = Vec::with_capacity(count);
    let mut stack: Vec<u32> = roots;
    while let Some(node) = stack.pop() {
        reversed.push(node);
        let begin = stack.len();
        let mut child = head[node as usize];
        while child != NONE {
            stack.push(child);
            child = next[child as usize];
        }
        stack[begin..].reverse();
    }
    reversed.reverse();
    reversed
}

/// Weighted column counts of L (diagonal block included), by the skeleton
/// matrix and least-common-ancestor method of Gilbert, Ng and Peyton.
fn column_counts(graph: &Graph, order: &[u32], inverse: &[u32], parent: &[u32]) -> Vec<u64> {
    let count = order.len();
    let post = {
        // Plain postorder; the caller's tree may not be postordered yet.
        let mut head = vec![NONE; count];
        let mut next = vec![NONE; count];
        let mut roots = Vec::new();
        for node in (0..count).rev() {
            let up = parent[node];
            if up == NONE {
                roots.push(node as u32);
            } else {
                next[node] = head[up as usize];
                head[up as usize] = node as u32;
            }
        }
        let mut post = Vec::with_capacity(count);
        let mut stack = Vec::new();
        while let Some(root) = roots.pop() {
            stack.push(root);
            while let Some(&top) = stack.last() {
                let child = head[top as usize];
                if child == NONE {
                    post.push(top);
                    stack.pop();
                } else {
                    head[top as usize] = next[child as usize];
                    stack.push(child);
                }
            }
        }
        post
    };
    let weight = |node: usize| graph.vertex_weight[order[node] as usize] as i64;
    let mut delta = vec![0i64; count];
    let mut first = vec![NONE; count];
    for (rank, &node) in post.iter().enumerate() {
        let mut current = node;
        delta[node as usize] = if first[node as usize] == NONE {
            weight(node as usize)
        } else {
            0
        };
        while current != NONE && first[current as usize] == NONE {
            first[current as usize] = rank as u32;
            current = parent[current as usize];
        }
    }
    let mut ancestor: Vec<u32> = (0..count as u32).collect();
    let mut max_first = vec![-1i64; count];
    let mut previous_leaf = vec![NONE; count];
    for &node in &post {
        let column = node as usize;
        if parent[column] != NONE {
            delta[parent[column] as usize] -= weight(column);
        }
        for &other in graph.adjacent(order[column] as usize) {
            let row = inverse[other as usize] as usize;
            if row <= column || first[column] as i64 <= max_first[row] {
                continue;
            }
            max_first[row] = first[column] as i64;
            let previous = previous_leaf[row];
            previous_leaf[row] = column as u32;
            delta[column] += weight(row);
            if previous != NONE {
                let mut root = previous;
                while root != ancestor[root as usize] {
                    root = ancestor[root as usize];
                }
                let mut walk = previous;
                while walk != root {
                    let up = ancestor[walk as usize];
                    ancestor[walk as usize] = root;
                    walk = up;
                }
                delta[root as usize] -= weight(row);
            }
        }
        if parent[column] != NONE {
            ancestor[column] = parent[column];
        }
    }
    for &node in &post {
        let up = parent[node as usize];
        if up != NONE {
            delta[up as usize] += delta[node as usize];
        }
    }
    delta.into_iter().map(|value| value as u64).collect()
}

/// Merges a supernode into its parent when they are adjacent and the explicit
/// zeros this stores are few, or the supernodes are too narrow for SIMD.
fn amalgamate(
    starts: &[u32],
    count: usize,
    parent: &[u32],
    counts: &[u64],
    weight: &[u64],
) -> Vec<(u32, u32)> {
    struct Node {
        begin: u32,
        end: u32,
        columns: u64,
        /// Columns plus sub rows.
        height: u64,
        zeros: f64,
    }
    let mut stack: Vec<Node> = Vec::with_capacity(starts.len());
    for (index, &begin) in starts.iter().enumerate() {
        let end = starts.get(index + 1).copied().unwrap_or(count as u32);
        let columns: u64 = (begin..end).map(|b| weight[b as usize]).sum();
        let mut node = Node {
            begin,
            end,
            columns,
            height: counts[begin as usize],
            zeros: 0.0,
        };
        while let Some(child) = stack.last() {
            let up = parent[child.end as usize - 1];
            if child.end != node.begin || up == NONE || up < node.begin || up >= node.end {
                break;
            }
            let new_columns = child.columns + node.columns;
            let new_height = child.columns + node.height;
            let added = child.columns as f64 * (new_height - child.height) as f64;
            let zeros = child.zeros + node.zeros + added;
            let k = new_columns as f64;
            let total = k * (k + 1.0) / 2.0 + k * (new_height - new_columns) as f64;
            let fraction = zeros / total;
            let merge = new_columns <= 12
                || (new_columns <= 24 && fraction < 0.6)
                || (new_columns <= 64 && fraction < 0.15)
                || fraction < 0.05;
            if !merge {
                break;
            }
            node = Node {
                begin: child.begin,
                end: node.end,
                columns: new_columns,
                height: new_height,
                zeros,
            };
            stack.pop();
        }
        stack.push(node);
    }
    stack
        .into_iter()
        .map(|node| (node.begin, node.end))
        .collect()
}
