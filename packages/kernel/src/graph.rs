//! Undirected weighted graphs in compressed adjacency form.

/// Symmetric adjacency structure without self loops.
///
/// `vertex_weight` counts the scalar unknowns behind a vertex, so a mesh node
/// with three free translations has weight three. Orderings minimise weighted
/// fill, which is the fill of the scalar factor.
#[derive(Clone, Debug, Default)]
pub struct Graph {
    pub offsets: Vec<u32>,
    pub neighbors: Vec<u32>,
    pub vertex_weight: Vec<u32>,
    pub edge_weight: Vec<u32>,
}

impl Graph {
    #[inline]
    pub fn len(&self) -> usize {
        self.vertex_weight.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.vertex_weight.is_empty()
    }

    #[inline]
    pub fn range(&self, vertex: usize) -> std::ops::Range<usize> {
        self.offsets[vertex] as usize..self.offsets[vertex + 1] as usize
    }

    #[inline]
    pub fn adjacent(&self, vertex: usize) -> &[u32] {
        &self.neighbors[self.range(vertex)]
    }

    pub fn total_weight(&self) -> u64 {
        self.vertex_weight.iter().map(|&w| w as u64).sum()
    }

    /// Collapses a symmetric scalar pattern onto blocks of unknowns.
    ///
    /// `block_of[i]` names the block of unknown `i` and must be dense in
    /// `0..block_count`. The block pattern is the union of the scalar pattern,
    /// so an incidental zero inside a nodal 3x3 block does not split the node.
    pub fn from_blocks(
        row_offsets: &[u32],
        columns: &[u32],
        block_of: &[u32],
        block_count: usize,
    ) -> Graph {
        let unknowns = block_of.len();
        let mut vertex_weight = vec![0u32; block_count];
        for &block in block_of {
            vertex_weight[block as usize] += 1;
        }
        // Bucket unknowns by block so each block's rows are visited together.
        let mut member_offsets = vec![0u32; block_count + 1];
        for block in 0..block_count {
            member_offsets[block + 1] = member_offsets[block] + vertex_weight[block];
        }
        let mut cursor = member_offsets.clone();
        let mut members = vec![0u32; unknowns];
        for (unknown, &block) in block_of.iter().enumerate() {
            members[cursor[block as usize] as usize] = unknown as u32;
            cursor[block as usize] += 1;
        }

        let mut marker = vec![u32::MAX; block_count];
        let mut offsets = Vec::with_capacity(block_count + 1);
        let mut neighbors = Vec::new();
        offsets.push(0u32);
        for block in 0..block_count {
            marker[block] = block as u32;
            for &unknown in
                &members[member_offsets[block] as usize..member_offsets[block + 1] as usize]
            {
                let row = unknown as usize;
                for &column in &columns[row_offsets[row] as usize..row_offsets[row + 1] as usize] {
                    let other = block_of[column as usize];
                    if marker[other as usize] != block as u32 {
                        marker[other as usize] = block as u32;
                        neighbors.push(other);
                    }
                }
            }
            offsets.push(neighbors.len() as u32);
        }
        let edge_weight = vec![1u32; neighbors.len()];
        Graph {
            offsets,
            neighbors,
            vertex_weight,
            edge_weight,
        }
    }
}
