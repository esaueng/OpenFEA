//! Checks of a matrix that comes from outside. The rest of the kernel indexes
//! memory with these numbers and takes only one triangle of the values.

use crate::graph::Graph;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InvalidPattern {
    /// The entries of `row` end before they begin, or past the last entry.
    Offsets { row: usize },
    /// `column` is outside the matrix.
    Column { row: usize, column: u32 },
}

/// Columns may come in any order, and repeated ones are added up.
pub fn check_pattern(row_offsets: &[u32], columns: &[u32]) -> Result<(), InvalidPattern> {
    let rows = row_offsets.len() - 1;
    if row_offsets[0] != 0 {
        return Err(InvalidPattern::Offsets { row: 0 });
    }
    for row in 0..rows {
        let (begin, end) = (row_offsets[row] as usize, row_offsets[row + 1] as usize);
        if begin > end || end > columns.len() {
            return Err(InvalidPattern::Offsets { row });
        }
        // The largest column decides, which keeps this loop free of branches.
        let largest = columns[begin..end].iter().fold(0, |most, &c| most.max(c));
        if begin < end && largest as usize >= rows {
            return Err(InvalidPattern::Column {
                row,
                column: largest,
            });
        }
    }
    Ok(())
}

/// Two blocks that are coupled in the row of `row` but not in that of `column`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OneSided {
    pub row: u32,
    pub column: u32,
}

/// The ordering, the elimination tree and the panel structure each read one
/// half of the block graph and take it for the other. Entries missing within a
/// coupled pair of blocks do no harm: the factor stores whole blocks.
pub fn check_symmetric(graph: &Graph) -> Result<(), OneSided> {
    let count = graph.len();
    // Lists of the transposed graph: `mirrored` names every vertex that couples
    // to a given one, which must couple back.
    let mut offsets = vec![0u32; count + 1];
    for &other in &graph.neighbors {
        offsets[other as usize + 1] += 1;
    }
    for vertex in 0..count {
        offsets[vertex + 1] += offsets[vertex];
    }
    let mut cursor = offsets.clone();
    let mut mirrored = vec![0u32; graph.neighbors.len()];
    for vertex in 0..count {
        for &other in graph.adjacent(vertex) {
            let slot = &mut cursor[other as usize];
            mirrored[*slot as usize] = vertex as u32;
            *slot += 1;
        }
    }
    let mut marker = vec![u32::MAX; count];
    for vertex in 0..count {
        for &other in graph.adjacent(vertex) {
            marker[other as usize] = vertex as u32;
        }
        for &other in &mirrored[offsets[vertex] as usize..offsets[vertex + 1] as usize] {
            if marker[other as usize] != vertex as u32 {
                return Err(OneSided {
                    row: other,
                    column: vertex as u32,
                });
            }
        }
    }
    Ok(())
}
