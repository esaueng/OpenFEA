//! From options to a finished mesh: longer or larger elements when the mesh
//! would have too many nodes, smaller ones where curved elements would fold.

use std::collections::VecDeque;
use std::sync::Arc;

use openfea_tetra::TetraError;

use crate::carrier::distance;
use crate::demand::{FINEST, Slack, Wishes};
use crate::error::{LastTry, SurfaceDefect, VolumeDefect};
use crate::local::{self, FaceSize};
use crate::part::Part;
use crate::prepare::Prepared;
use crate::quadratic::{FLATTEST, LARGEST_DENT, QuadraticMesh, Straightened, curved_sicn};
use crate::shorter::Shorter;
use crate::size::SizeDemand;
use crate::stretch::{Ends, Longer, Map, Places};
use crate::surface::{mesh_shorter, mesh_surface_with, same_volume};
use crate::sweep::{Made, TWISTED, whole};
use crate::truer::{Found, GROWTH, truer, worst};
use crate::volume::{SolidMesh, fill_surface, most_tets};
use crate::{MeshError, MeshOptions};

/// A part with sizes on single faces, and the options to mesh it with.
///
/// The sizes on the faces get larger together with the general one. If that is
/// far above the part, it is taken as the largest that means anything there, so
/// that it stays a number however much larger it gets.
pub(crate) fn sized<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
    faces: &[FaceSize],
) -> Result<(Prepared<'a>, MeshOptions), MeshError> {
    let prepared = Prepared::new(part)?;
    if faces.is_empty() {
        return Ok((prepared, *options));
    }
    let used = prepared.within_part(options);
    Ok((prepared.with_sizes(&used, faces), used))
}

impl SolidMesh<'_> {
    /// Say what became of the sizes, those of `asked` and those on single faces.
    pub(crate) fn measure(&mut self, faces: &[FaceSize], asked: &MeshOptions, used: &MeshOptions) {
        let factor = self.coarsened.map_or(1.0, |made| made.factor);
        self.sized_faces = local::outcomes(&self.surface, faces, used.max_size, factor);
        if let Some(made) = self.coarsened {
            self.coarsened = Coarsening::of(asked, made.factor, made.needed_nodes);
        }
    }
}

/// How the sizes were enlarged to stay within [`MeshOptions::max_nodes`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coarsening {
    /// `max_size` as asked for.
    pub requested_size: f64,
    /// `max_size` as used.
    pub used_size: f64,
    /// Every size was multiplied by this, on curved faces, walls and strips
    /// too.
    pub factor: f64,
    /// Nodes the requested sizes need with ten-node elements, if that mesh
    /// was finished; `None` if it was given up because it was far too large.
    pub needed_nodes: Option<usize>,
    /// The limit.
    pub max_nodes: usize,
}

impl Coarsening {
    /// None with the sizes asked for.
    pub(crate) fn of(options: &MeshOptions, factor: f64, needed: Option<usize>) -> Option<Self> {
        (factor > 1.0).then(|| Self {
            requested_size: options.max_size,
            used_size: (options.max_size * factor).min(f64::MAX),
            factor,
            needed_nodes: needed,
            max_nodes: options.max_nodes.unwrap_or(usize::MAX),
        })
    }
}

/// Most meshes finished to find one within the node limit.
const TRIES: usize = 8;
/// Larger elements seldom help a mesh that loses the shape of the part, as
/// those of long thin tubes do. After such meshes with this many nodes
/// together the tries end: two with a limit of 166,666, all of [`TRIES`] with
/// one below 37,500.
const LOST: usize = 300_000;
/// Most tries given up early because the mesh became far too large. They cost
/// little, and each makes the elements 1.7 times larger, so sizes a million
/// times too small still lead to a mesh. The tries end before that when the
/// elements can not get any larger.
const UNFINISHED: usize = 64;
/// After this many of them with equal sides the largest elements there can be are
/// tried. If even those are far too many, as on a long thread, nothing between
/// can fit, and each further try would take as long as the first.
const HOPELESS_TRIES: usize = 3;
/// Every size times this is far above any part.
const HUGE: f64 = 1e12;
/// The tries end after this much [`Prepared::work`], so that no refusal takes
/// much longer than a minute in WebAssembly. Those given up early are not in
/// it.
const WORK: usize = 2_650_000;
/// The same where the longer elements with the fewest nodes are the start,
/// because most nodes are at the ends of the straight pieces.
const LESS: usize = 2_000_000;
/// After this much work the search is hurried: longer elements get larger in
/// longer steps, and the first larger mesh that is not usable is the last.
pub(crate) const LATE: usize = 1_200_000;
/// How much larger, at least, they get then if the last step hardly saved nodes.
const LEAP: f64 = 2.0;
/// Part of the node limit to aim for when making the elements larger.
const AIM: f64 = 0.92;
/// A mesh with fewer nodes than this part of the limit was made too coarse.
const WASTE: f64 = 0.6;
/// Power of the element size by which the number of nodes falls: 2 for thin
/// sheets, 3 for solid blocks.
const FALL: f64 = 2.3;

/// How much larger the elements get after a size at which no mesh was usable.
const STEP: f64 = 1.25;

/// Straight pieces are only taken out if this part of the area or less is left
/// without them.
const WORTH: f64 = 0.8;
/// How much larger the elements across straight pieces may get before all do,
/// step by step.
const WIDER: [f64; 2] = [1.5, 2.5];
/// With less than this part of the limit after the last step, one node less on
/// some edges of a section can be enough.
pub(crate) const CLOSE: f64 = 1.08;
/// With less than this part of the limit the nodes may be few enough if those on
/// the two sides of a wall do not have to face each other.
const NEAR: f64 = 1.1;
/// Least growth from one such try to the next.
const GROWN: f64 = 1.2;
/// If the ends of the straight pieces need more than this part of the node
/// limit on their surface alone, they are made shorter after the first of these
/// steps, and else after the last one.
const CROWDED: f64 = 0.2;
/// With more than this part there is nothing to be gained between the steps.
const PACKED: f64 = 0.5;
/// With more than this part the shortest ends are worth more than the best
/// elements in the middle, when all have to get larger.
pub(crate) const FULL: f64 = 0.3;
/// The same as [`FALL`] with longer elements, whose length across the thin
/// walls does not grow.
const FALL_LONG: f64 = 1.5;
/// If larger elements leave more than this part of the nodes, the next are
/// larger by more.
const IDLE: f64 = 0.97;
/// After this many meshes with longer elements that are not usable, none are
/// tried any more. The first one leads to other ends of the straight pieces.
const MISFITS: usize = 3;

/// Rounds of smaller elements around edges that had to stay straight.
const REFINEMENTS: usize = 3;
/// Edges further off the surface than this part of their length get smaller
/// elements even where the options do not want any that small. An arc is this
/// far from its chord if it turns by 45 degrees.
const WANTED_DENT: f64 = 0.1;
/// Rounds as long as the mesh would be refused otherwise.
const CURES: usize = 6;
/// But only [`REFINEMENTS`] with larger elements, if more is wrong than this: two
/// or three edges.
const HOPELESS: f64 = 0.3;
/// After this much work there is one more than that at most, and none if more is
/// wrong than this.
const LAST: usize = 1_600_000;
const LOST_CAUSE: f64 = 1.0;
/// With more straightened edges than this it is not single places where the size
/// asked for is too large for the walls, and longer elements are tried.
const MANY: usize = 10;
/// With more straightened edges than this a section that is drawn out folds, in
/// every layer. If one round does not cure that, none does.
const ALL: usize = 1000;

/// Mesh `part` with tetrahedra.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_solid<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<SolidMesh<'a>, MeshError> {
    mesh_solid_with(part, options, &[])
}

/// [`mesh_solid`] with sizes on single faces. [`SolidMesh::sized_faces`] says
/// what became of them.
///
/// From such a face the size grows by half a unit for each unit of distance, or
/// by [`MeshOptions::growth`] if that is less, up to the general one. Where
/// curvature, a wall or a short edge needs less it is less, so a face never gets
/// larger elements by a size of its own. To keep [`MeshOptions::max_nodes`]
/// elements first get longer along straight pieces, only beyond where the size of
/// a face is felt unless it runs along the piece itself, and then larger across
/// those pieces, but not on these faces. If that is not enough all get larger,
/// these too, by the same factor.
///
/// # Errors
/// As [`mesh_solid`], and for a size that is not finite and positive.
pub fn mesh_solid_with<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
    faces: &[FaceSize],
) -> Result<SolidMesh<'a>, MeshError> {
    options.validate()?;
    local::validate(faces)?;
    let (prepared, used) = sized(part, options, faces)?;
    let mut mesh = fitted(&prepared, &used, &mut Search::new(), &mut None)?;
    mesh.measure(faces, options, &used);
    Ok(mesh)
}

/// What is known about the sizes that were tried.
pub(crate) struct Search {
    /// The next one, as a factor for the sizes asked for.
    factor: f64,
    /// The largest factor known to need too many nodes, or to lead to no
    /// usable mesh.
    above: f64,
    needed: Option<usize>,
    /// The fewest nodes needed at the size asked for with the longest elements,
    /// if those were too many.
    least: Option<usize>,
    finished: usize,
    unfinished: usize,
    /// How many of the finished ones lost the shape of the part.
    lost: usize,
    /// Why the last mesh was not usable, if that was not its size, and its
    /// factor.
    failure: Option<(MeshError, f64)>,
    /// Whether and how the elements are longer along straight pieces.
    longer: Option<Longer>,
    /// How often longer elements were made larger everywhere.
    enlarged: usize,
    /// Nodes that were needed before the last of these.
    last: Option<usize>,
    /// Meshes with longer elements that were not usable.
    misfits: usize,
    /// Whether they had to be larger as well, across the pieces or everywhere,
    /// because of the node limit. With equal sides they would have to get
    /// larger still.
    hopeless: bool,
    /// Whether elements that are truer to a twist were tried because they need
    /// the fewest nodes, which is done once.
    truer: bool,
    /// Whether they were made or tried for the twist, which is done once as well.
    truest: bool,
    /// Longer elements that were passed over, and what part of the limit they
    /// needed at the size asked for. They get their turn if larger ones of the
    /// others lead to nothing.
    spare: Option<(Longer, f64)>,
    /// Longer elements that failed at the size asked for, and those that needed
    /// the fewest nodes if that is hardly more than allowed, with the places on
    /// edges as they are without looking across the wall. With what part of the
    /// limit they needed, or zero.
    alone: Vec<(Longer, f64)>,
    /// Those of them that are next, once none of the others led to a mesh.
    turn: VecDeque<Longer>,
    /// The work before them. What they take does not count, so all that comes
    /// after them is as it would be without them.
    before: Option<usize>,
    /// What to go on with if a mesh with them turns out not to be usable.
    after: Option<Longer>,
    /// The search ends after this much work, or with none with the first mesh that
    /// has too many nodes.
    most: Option<usize>,
    /// What is wrong with the mesh of the size asked for, if it lost the shape
    /// of the part with equal sides.
    first: Option<MeshError>,
}

impl Search {
    /// One that only finds a mesh of the size asked for.
    pub(crate) fn once() -> Self {
        Self {
            most: None,
            ..Self::new()
        }
    }

    /// One that ends sooner, as so much work was done for the same mesh.
    pub(crate) fn with_less(spent: usize) -> Self {
        Self {
            most: Some(WORK.saturating_sub(spent)),
            ..Self::new()
        }
    }

    /// Nodes that the sizes asked for need, if that is known.
    pub(crate) const fn needed(&self) -> Option<usize> {
        self.needed
    }

    pub(crate) fn new() -> Self {
        Self {
            factor: 1.0,
            above: 1.0,
            needed: None,
            least: None,
            finished: 0,
            unfinished: 0,
            lost: 0,
            failure: None,
            longer: None,
            enlarged: 0,
            last: None,
            misfits: 0,
            hopeless: false,
            truer: false,
            truest: false,
            spare: None,
            alone: Vec::new(),
            turn: VecDeque::new(),
            before: None,
            after: None,
            most: Some(WORK),
            first: None,
        }
    }

    const fn may_go_on(&self, limit: usize) -> bool {
        !self.hopeless
            && self.finished < TRIES
            && self.unfinished < UNFINISHED
            && self.lost.saturating_mul(limit) < LOST
    }

    /// Whether this much [`Prepared::work`] is enough, given what came out.
    fn took_long(&self, work: usize) -> bool {
        let failed = self.failure.as_ref().is_some_and(|last| last.1 > 1.0);
        let most = self.most.unwrap_or(WORK);
        work >= if failed { LATE } else { most }
    }

    /// Go on with larger elements after this fault of a mesh with `factor`.
    /// Whether there are any tries left is asked before the next one.
    ///
    /// # Errors
    /// The fault, if it has nothing to do with the node limit: one at the size
    /// asked for, or one of the part.
    fn go_on(&mut self, factor: f64, fault: MeshError) -> Result<(), MeshError> {
        if self.longer.is_some_and(|now| now.places == Places::Own) {
            self.longer = self.after.take();
            self.finished -= 1;
            return Ok(());
        }
        if let Some(longer) = self.longer {
            // What longer elements lose says nothing about the others, not
            // even that there is something wrong with the part.
            self.misfits += 1;
            if factor <= 1.0 {
                // The node limit was not the matter.
                self.least = None;
                self.stand_alone(longer, 0.0);
            }
            if self.misfits >= MISFITS || is_about_the_part(&fault) {
                self.misfits = MISFITS;
                self.longer = None;
                self.hopeless = self.enlarged > 0 || longer.across > 1.0;
                if let Some(first) = self.first.take() {
                    return Err(first);
                }
            } else if longer.ends == Ends::USUAL {
                self.longer = Some(Longer {
                    ends: Ends::SHORT,
                    ..longer
                });
                self.failure = Some((fault, factor));
                return Ok(());
            }
        } else if factor <= 1.0 || is_about_the_part(&fault) {
            return Err(fault);
        } else {
            self.lost += usize::from(is_about_the_shape(&fault));
        }
        if factor <= 1.0 {
            self.take_turns();
        }
        self.failure = Some((fault, factor));
        self.above = factor;
        self.factor = factor * STEP;
        Ok(())
    }

    /// Keep longer elements that may do better with other places on the edges.
    fn stand_alone(&mut self, longer: Longer, excess: f64) {
        if excess >= NEAR || self.alone.iter().any(|a| excess >= a.1 && a.1 > 0.0) {
            return;
        }
        if excess > 0.0 {
            self.alone.retain(|a| a.1 <= 0.0);
        }
        let places = Places::Own;
        self.alone.push((Longer { places, ..longer }, excess));
    }

    /// Those are next.
    fn take_turns(&mut self) {
        self.turn = self.alone.drain(..).map(|a| a.0).collect();
    }

    /// The first mesh of the size asked for with them that fits.
    fn alone<'a>(
        &mut self,
        prepared: &Prepared<'a>,
        options: &MeshOptions,
        limit: usize,
    ) -> Option<Found<'a>> {
        let before = prepared.work();
        while let Some(longer) = self.turn.pop_front() {
            match attempt(prepared, options, &[], Some(longer)) {
                Ok(Made::Mesh(mesh)) if mesh.ten_node_count() <= limit => {
                    self.before = Some(before);
                    return Some((*mesh, longer));
                }
                Ok(Made::TooMany { nodes, .. }) => {
                    self.least = self.least.map(|least| least.min(nodes));
                }
                _ => {}
            }
        }
        prepared.forget(before);
        None
    }

    /// Whether longer elements along straight pieces are the next thing to
    /// try, after a mesh with equal sides that has too many nodes or lost the
    /// shape of the part. That comes before larger ones everywhere, because it
    /// leaves the walls and curves as they are.
    fn lengthens(&mut self, prepared: &Prepared<'_>, options: &MeshOptions) -> bool {
        let may = options.max_nodes.is_some()
            && self.factor <= 1.0
            && self.misfits == 0
            && self.longer.is_none();
        if may {
            self.longer = [Ends::USUAL, Ends::SHORT]
                .into_iter()
                .find(|&ends| prepared.kept(options, ends) <= WORTH)
                .map(|ends| Longer {
                    across: 1.0,
                    ends,
                    bulge: None,
                    places: Places::Facing,
                });
        }
        may && self.longer.is_some()
    }

    /// Whether to try larger elements across the straight pieces, or longer
    /// ones closer to their ends, after too many nodes with the longest ones.
    /// `ends` is the part of the limit that is on the surface of the ends.
    fn widens(&mut self, excess: f64, ends: f64) -> bool {
        let next = self.longer.filter(|_| self.factor <= 1.0).and_then(|now| {
            let step = WIDER.into_iter().find(|&step| step > now.across);
            let wide = now.across >= WIDER[0];
            if step.is_none() && now.places == Places::Facing && excess < CLOSE && ends < FULL {
                let places = Places::Fewer;
                return Some(Longer { places, ..now });
            }
            // If that was not enough, it says nothing about other ends.
            let now = facing(now);
            if now.ends == Ends::USUAL && (step.is_none() || (wide && ends > CROWDED)) {
                let ends = Ends::SHORT;
                return Some(Longer { ends, ..now });
            }
            let step = step?;
            let grown = now.across * (excess * 1.05).max(GROWN);
            // Not two tries that hardly differ.
            let across = if grown > 0.9 * step || ends > PACKED {
                step
            } else {
                grown
            };
            Some(Longer { across, ..now })
        });
        self.longer = next.or_else(|| self.longer.map(facing));
        next.is_some()
    }

    /// Start again to make all elements larger, with the longer ones that were
    /// passed over. Whether there are any.
    fn turn_back(&mut self) -> bool {
        let Some((longer, excess)) = self.spare.take() else {
            return false;
        };
        *self = Self {
            factor: (excess / AIM).powf(1.0 / FALL_LONG).max(1.05),
            needed: self.needed,
            least: self.least,
            longer: Some(longer),
            enlarged: 1,
            truer: true,
            truest: self.truest,
            turn: std::mem::take(&mut self.turn),
            first: self.first.take(),
            ..Self::new()
        };
        true
    }

    /// Go on with this mesh.
    fn take<'a>(&mut self, found: Found<'a>) -> SolidMesh<'a> {
        let (mut mesh, longer) = found;
        self.finished += 1;
        self.longer = Some(longer);
        if let Some(coarsened) = &mut mesh.coarsened {
            coarsened.needed_nodes = self.needed;
        }
        if let Some(stretched) = &mut mesh.stretched {
            stretched.needed_nodes = self.needed;
        }
        mesh
    }

    /// Why there is no mesh: the part is too long for the limit, or what was
    /// wrong with the last one.
    fn refusal(&mut self, limit: usize) -> MeshError {
        let long = self.least.map(|nodes| (MeshError::TooLong { nodes }, 1.0));
        MeshError::TooManyNodes {
            limit,
            last: long
                .or_else(|| self.failure.take())
                .map(|(fault, factor)| LastTry {
                    factor,
                    fault: Box::new(fault),
                }),
        }
    }
}

/// The same with nodes that face each other across a wall.
fn facing(longer: Longer) -> Longer {
    let places = Places::Facing;
    Longer { places, ..longer }
}

/// The mesh, with larger elements where that is needed to stay within the
/// node limit. If it was made again to be truer to a twist, what is to be done
/// without that is left in `plain`.
fn fitted<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    search: &mut Search,
    plain: &mut Option<Plain<'a>>,
) -> Result<SolidMesh<'a>, MeshError> {
    let Some(limit) = options.max_nodes else {
        return attempt(prepared, options, &[], None).and_then(only_mesh);
    };
    if let Some(before) = search.before.take() {
        prepared.forget(before);
    }
    // The mesh of the smallest factor known to fit.
    let mut best: Option<SolidMesh<'a>> = None;
    let mut far_off = 0;
    while search.may_go_on(limit) && !search.took_long(prepared.work()) {
        if let Some(found) = search.alone(prepared, options, limit) {
            search.after = search.longer;
            best = Some(search.take(found));
            break;
        }
        let factor = search.factor;
        let enlarged = options.coarser(factor);
        let mut share = 0.0;
        let (nodes, mesh) = match attempt(prepared, &enlarged, &[], search.longer) {
            Ok(Made::Mesh(mesh)) => (Some(mesh.ten_node_count()), Some(*mesh)),
            Ok(Made::TooMany { nodes, ends }) => {
                share = ends as f64 / limit as f64;
                (Some(nodes), None)
            }
            Err(e) if is_too_large(&e) => (None, None),
            Err(_) if best.is_some() => break,
            Err(e) if is_about_the_shape(&e) && search.lengthens(prepared, options) => {
                search.finished += 1;
                search.first = Some(e);
                continue;
            }
            Err(e) => {
                search.finished += 1;
                search.go_on(factor, e)?;
                continue;
            }
        };
        if mesh.is_some() {
            search.finished += 1;
        } else {
            search.unfinished += 1;
        }
        if factor <= 1.0 && search.longer.is_none() {
            search.needed = nodes;
        }
        if let (Some(count), Some(mut mesh)) = (nodes, mesh)
            && count <= limit
        {
            mesh.coarsened = Coarsening::of(options, factor, search.needed);
            if let Some(stretched) = &mut mesh.stretched {
                stretched.needed_nodes = search.needed;
            }
            best = Some(mesh);
            // Close below a size that failed there may be others that do.
            if factor <= 1.0
                || count as f64 >= WASTE * limit as f64
                || factor < 1.1 * search.above
                || search.failure.is_some()
            {
                break;
            }
        } else {
            if search.most.is_none() {
                return Err(search.refusal(limit));
            }
            if factor <= 1.0 && search.longer.is_some() {
                search.least = search.least.into_iter().chain(nodes).min();
            }
            let mut excess = nodes.map(|n| n as f64 / limit as f64);
            if factor <= 1.0
                && let Some(longer) = search.longer.filter(|l| l.places == Places::Facing)
                && let Some(excess) = excess
            {
                search.stand_alone(longer, excess);
            }
            if best.is_none()
                && (search.lengthens(prepared, options)
                    || search.widens(excess.unwrap_or(f64::INFINITY), share))
            {
                continue;
            }
            if best.is_none()
                && factor <= 1.0
                && let Some(longer) = search.longer
                && !search.truer
            {
                search.truer = true;
                let better = truer(prepared, options, None);
                search.take_turns();
                match better {
                    Ok(better) => {
                        search.truest = true;
                        let other = (worst(&better.0) > TWISTED)
                            .then(|| search.alone(prepared, options, limit))
                            .flatten();
                        search.turn.clear();
                        if let Some(other) = other
                            && worst(&other.0) < worst(&better.0)
                        {
                            *plain = Some(Plain::Mesh(Box::new(better)));
                            return Ok(search.take(other));
                        }
                        *plain = Some(Plain::Longer(longer));
                        return Ok(search.take(better));
                    }
                    // Larger elements are next. Where most nodes are at the
                    // ends, those with the shortest ones are the better start.
                    Err(Some((nodes, fewest))) => {
                        let is_less = search.least.is_none_or(|n| nodes < n);
                        search.least = search.least.into_iter().chain([nodes]).min();
                        let part = nodes as f64 / limit as f64;
                        if is_less && share > FULL {
                            search.spare = excess.map(|excess| (longer, excess));
                            search.longer = Some(fewest);
                            search.most = Some(LESS);
                            excess = Some(part);
                        } else {
                            search.spare = Some((fewest, part));
                        }
                    }
                    Err(None) => {}
                }
            }
            search.above = factor;
            if best.is_none() {
                if prepared.is_coarsest(&enlarged) {
                    break;
                }
                far_off += usize::from(nodes.is_none() && search.longer.is_none());
                if far_off == HOPELESS_TRIES && nodes.is_none() {
                    let largest = coarsest(prepared, options);
                    if largest.is_err_and(|e| is_too_large(&e)) {
                        break;
                    }
                }
                // An unfinished mesh needs at least the limit; how much more
                // is not known.
                let excess = excess.unwrap_or(3.0);
                // Around a tight bend the nodes can hardly get fewer over a
                // wide range of sizes. After two finished meshes with too many
                // the steps grow.
                let power = nodes.map_or(1, |_| search.finished.max(2) - 1);
                // With longer elements that is so for the corners of a hollow
                // section.
                let mut least = 1.05;
                let power = search.longer.map_or(power as f64 / FALL, |_| {
                    let idle = |(old, new)| new as f64 > IDLE * old as f64;
                    let idle = search.last.zip(nodes).is_some_and(idle);
                    search.last = nodes;
                    search.enlarged += 1 + usize::from(idle);
                    if idle && prepared.work() >= LATE {
                        least = LEAP;
                    }
                    search.enlarged.min(3) as f64 / FALL_LONG
                });
                search.factor *= (excess / AIM).powf(power).max(least);
                continue;
            }
        }
        let fits = best.as_ref().and_then(|m| m.coarsened);
        search.factor = (search.above * fits.map_or(search.above, |c| c.factor)).sqrt();
    }
    if best.is_none() && prepared.work() < LATE && search.turn_back() {
        return fitted(prepared, options, search, plain);
    }
    let mesh = best.ok_or_else(|| search.refusal(limit))?;
    let Some(longer) = search.longer.filter(|_| !search.truest) else {
        return Ok(mesh);
    };
    let made = mesh.stretched.as_ref();
    // Still larger elements are worse for a pipe than a little too much
    // stiffness.
    let is_larger = mesh.coarsened.is_some();
    if made
        .is_none_or(|made| made.bulge <= 0.0 || made.twist <= TWISTED || (is_larger && !made.open))
    {
        return Ok(mesh);
    }
    search.truest = true;
    let first = (mesh, longer);
    let Ok(better) = truer(prepared, options, Some(&first)) else {
        return Ok(first.0);
    };
    *plain = Some(Plain::Mesh(Box::new(first)));
    Ok(search.take(better))
}

/// Nodes of a mesh with the largest elements there can be, if those are usable.
/// What it takes is not counted.
pub(crate) fn coarsest(prepared: &Prepared<'_>, options: &MeshOptions) -> Result<usize, MeshError> {
    let before = prepared.work();
    let largest = attempt(prepared, &options.coarser(HUGE), &[], None);
    prepared.forget(before);
    largest.map(|made| match made {
        Made::Mesh(mesh) => mesh.ten_node_count(),
        Made::TooMany { nodes, .. } => nodes,
    })
}

/// Whether the attempt ended because the mesh became too large.
pub(crate) const fn is_too_large(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::TooManyTriangles { .. } | MeshError::Fill(TetraError::WorkLimit { .. })
    )
}

/// Whether no element size would have led to a mesh.
pub(crate) const fn is_about_the_part(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::SeparateLumps { .. }
            | MeshError::UnsureVolume { .. }
            | MeshError::OpenBoundary { .. }
            | MeshError::NonManifold { .. }
            | MeshError::UnmatchedEdge { .. }
            | MeshError::InsideOut { .. }
            | MeshError::Wall(_)
            | MeshError::Kernel(_)
    )
}

/// Whether a mesh lost the shape of the part.
const fn is_about_the_shape(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::BadSurface(SurfaceDefect::SelfIntersection { .. })
            | MeshError::BadVolume(
                VolumeDefect::Inexact { .. }
                    | VolumeDefect::TooStraight { .. }
                    | VolumeDefect::Crossing { .. }
            )
    )
}

/// What there is besides a mesh that is truer to a twist.
enum Plain<'a> {
    /// The one before it.
    Mesh(Box<Found<'a>>),
    /// None, and the search goes on with this.
    Longer(Longer),
}

/// The mesh, or that it is too large.
fn only_mesh(made: Made<'_>) -> Result<SolidMesh<'_>, MeshError> {
    match made {
        Made::Mesh(mesh) => Ok(*mesh),
        Made::TooMany { nodes, .. } => Err(MeshError::TooManyNodes {
            limit: nodes,
            last: None,
        }),
    }
}

/// One mesh with fixed options. With `longer` the elements are longer along the
/// straight pieces of the part, and the places of `extra` are on the shorter
/// part.
pub(crate) fn attempt<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    extra: &[SizeDemand],
    longer: Option<Longer>,
) -> Result<Made<'a>, MeshError> {
    let asked = options;
    let local = prepared.local(asked);
    let mut options = prepared.within_part(asked);
    if let Some(nodes) = options.max_nodes {
        // Every closed surface of n triangles has about n / 2 corners and
        // 3 n / 2 edges, so ten-node elements need 2 n nodes on it alone.
        options.max_triangles = options.max_triangles.min(nodes / 2 + 100);
    }
    let most = most_tets(&options);
    let map = longer.and_then(|longer| {
        let map = prepared.map(asked, longer.ends)?;
        Some((longer, map))
    });
    let Some((longer, map)) = map else {
        prepared.rules_within_reach(asked, options.max_triangles)?;
        let surface = mesh_surface_with(prepared, &options, local.map(Arc::new), extra, most)?;
        prepared.count(surface.triangles.len(), 0);
        let made = fill_surface(surface, &options)?;
        prepared.count(0, made.tets.len());
        return Ok(Made::Mesh(Box::new(made)));
    };
    if longer.bulge.is_some() {
        options.growth = options.growth.max(GROWTH);
    }
    let shorter = local.as_ref().map(|local| Arc::new(local.along(&map)));
    let wishes = Wishes::near(options, &longer, slack(&map)).with(shorter);
    let part = Shorter::new(prepared, &Arc::new(map))?;
    let shorter = Prepared::of_shorter(&part)?;
    let surface = mesh_shorter(prepared, &shorter, &wishes, extra, most)?;
    prepared.count(surface.triangles.len(), 0);
    whole(prepared, &part, surface, &options, local.as_ref(), longer)
}

/// Where larger elements may be allowed: at the sections, up to the ends of the
/// straight pieces.
fn slack(map: &Map) -> Vec<Slack> {
    let cuts = map.steps.iter().flat_map(|step| {
        let cuts = step.cuts.iter();
        cuts.map(|cut| (step.way, 2.0 * cut.margin))
    });
    let runs = map.runs.iter().map(|run| {
        let [a, b] = run.ends;
        map.shorten(a + (b - a) * 0.5)
    });
    cuts.zip(runs)
        .map(|((way, reach), at)| Slack { at, way, reach })
        .collect()
}

/// Mesh `part` with ten-node tetrahedra.
///
/// Boundary edges that have to stay straight, because an element would fold
/// otherwise, get smaller elements around them, as long as that helps and the
/// mesh stays within [`MeshOptions::max_nodes`]. Those that remain are listed
/// in [`QuadraticMesh::straightened`], unless they are so far off the surface
/// that the mesh is refused.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_quadratic<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    mesh_quadratic_with(part, options, &[])
}

/// [`mesh_quadratic`] with sizes on single faces, as in [`mesh_solid_with`].
///
/// # Errors
/// As [`mesh_quadratic`], and for a size that is not finite and positive.
pub fn mesh_quadratic_with<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
    faces: &[FaceSize],
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    options.validate()?;
    local::validate(faces)?;
    let (prepared, used) = sized(part, options, faces)?;
    let (mut mesh, ten) = quadratic(&prepared, &used, &mut Search::new())?;
    mesh.measure(faces, options, &used);
    Ok((mesh, ten))
}

pub(crate) fn quadratic<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    search: &mut Search,
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    let mut plain = None;
    loop {
        let mesh = fitted(prepared, options, search, &mut plain)?;
        let factor = mesh.coarsened.map_or(1.0, |c| c.factor);
        let mut made = curved(prepared, options, search.longer, mesh);
        match (made.is_err(), plain.take()) {
            (true, Some(Plain::Mesh(first))) => {
                let (mesh, longer) = *first;
                search.longer = Some(longer);
                made = curved(prepared, options, search.longer, mesh);
            }
            (true, Some(Plain::Longer(longer))) => {
                search.longer = Some(longer);
                continue;
            }
            _ => {}
        }
        match made {
            Err(e) if is_about_the_shape(&e) && search.lengthens(prepared, options) => {
                search.first = Some(e);
            }
            Err(e) => search.go_on(factor, e)?,
            Ok(made) if made.is_poor() && search.lengthens(prepared, options) => {
                let longer = fitted(prepared, options, search, &mut plain)
                    .and_then(|mesh| curved(prepared, options, search.longer, mesh));
                return Ok(match longer {
                    Ok(longer) if longer.is_better(&made) => longer.meshes,
                    _ => made.meshes,
                });
            }
            Ok(made) => return Ok(made.meshes),
        }
    }
}

/// A finished mesh with ten-node elements.
struct Curved<'a> {
    meshes: (SolidMesh<'a>, QuadraticMesh),
    /// Whether edges stayed straight for want of nodes.
    cramped: bool,
}

impl Curved<'_> {
    /// Whether longer elements may do better.
    fn is_poor(&self) -> bool {
        self.cramped || self.is_flat() || self.meshes.1.straightened.len() > MANY
    }

    fn is_flat(&self) -> bool {
        self.meshes.1.report.min_sicn < FLATTEST
    }

    /// Whether fewer edges are straight than in a mesh of the size asked for, or
    /// not more and none of its elements is too flat, and they are not larger.
    fn is_better(&self, than: &Self) -> bool {
        let straight = |made: &Self| made.meshes.1.straightened.len();
        let cured = than.is_flat() && !self.is_flat();
        self.meshes.0.coarsened.is_none() && straight(self) < straight(than) + usize::from(cured)
    }
}

/// Refuse elements whose SICN is below [`FLATTEST`]. The app refuses them too.
fn not_flat(shapes: impl Iterator<Item = f64>) -> Result<(), VolumeDefect> {
    let shapes = shapes.zip(0..);
    match shapes.min_by(|a, b| a.0.total_cmp(&b.0)) {
        Some((sicn, tet)) if sicn < FLATTEST => Err(VolumeDefect::Flat { tet, sicn }),
        _ => Ok(()),
    }
}

/// `mesh` with ten-node elements, and smaller ones where those would fold.
fn curved<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    longer: Option<Longer>,
    mut mesh: SolidMesh<'a>,
) -> Result<Curved<'a>, MeshError> {
    let limit = options.max_nodes.unwrap_or(usize::MAX);
    let (bends, mut cramped) = mesh.unfold(limit);
    let exact = mesh.surface.report.exact_volume;
    let mut ten = mesh.curve(&bends)?;
    let mut faults = Faults::of(&ten, exact);
    let used = options.coarser(mesh.coarsened.map_or(1.0, |c| c.factor));
    let mut extra = Vec::new();
    faults.demands(&mesh, &ten, &used, &mut extra);
    for round in 0..CURES {
        if (ten.straightened.is_empty() && faults.crossings.is_empty())
            || (round >= REFINEMENTS && !faults.is_worth_it(used.max_size > options.max_size))
            || (faults.refused
                && prepared.work() >= LAST
                && (round > REFINEMENTS || faults.amount >= LOST_CAUSE))
            || (round > 0 && faults.refused && longer.is_some() && ten.straightened.len() > ALL)
        {
            break;
        }
        let mut finer = match attempt(prepared, &used, &extra, longer) {
            Ok(Made::Mesh(finer)) => *finer,
            made => {
                cramped |= made.map_or_else(|e| is_too_large(&e), |_| true);
                break;
            }
        };
        if finer.ten_node_count() > limit {
            cramped = true;
            break;
        }
        let (bends, is_cramped) = finer.unfold(limit);
        cramped |= is_cramped;
        let Ok(next) = finer.curve(&bends) else {
            break;
        };
        let left = Faults::of(&next, exact);
        left.demands(&finer, &next, &used, &mut extra);
        // Between two faces that touch at an angle of zero smaller elements
        // only multiply the straight edges.
        let better = if left.refused != faults.refused {
            faults.refused
        } else if faults.amount > 0.0 {
            left.amount < faults.amount
        } else {
            left.amount <= 0.0
                && next.straightened.len() < ten.straightened.len()
                && missed(&next) <= missed(&ten)
        };
        if better {
            finer.coarsened = mesh.coarsened;
            let needed = mesh.stretched.take().and_then(|s| s.needed_nodes);
            if let Some(stretched) = &mut finer.stretched {
                stretched.needed_nodes = needed;
            }
            (mesh, ten, faults) = (finer, next, left);
        } else if !faults.refused {
            break;
        }
    }
    let ten = ten.exact(exact)?;
    if longer.is_some() {
        // Where one element goes round a small radius nothing may have cured it.
        let shape = |t: &[u32; 10]| curved_sicn(&t.map(|v| ten.positions[v as usize]));
        let shapes = ten.tets.iter().map(shape);
        not_flat(shapes).map_err(MeshError::BadVolume)?;
    }
    cramped &= !ten.straightened.is_empty();
    Ok(Curved {
        meshes: (mesh, ten),
        cramped,
    })
}

/// What smaller elements should cure, and may have the mesh refused.
pub(crate) struct Faults {
    pub crossings: Vec<[u32; 2]>,
    /// The number of them, and by how much edges are too far off the surface.
    pub amount: f64,
    /// Whether the mesh is of no use with them.
    pub refused: bool,
}

impl Faults {
    pub(crate) fn of(mesh: &QuadraticMesh, exact: f64) -> Self {
        let crossings = mesh.crossings();
        let dents = || mesh.straightened.iter().map(Straightened::dent);
        let excess: f64 = dents().map(|d| (d - WANTED_DENT).max(0.0)).sum();
        Self {
            amount: excess + crossings.len() as f64,
            refused: !crossings.is_empty()
                || dents().any(|d| d > LARGEST_DENT)
                || !same_volume(mesh.report.volume, exact),
            crossings,
        }
    }

    /// Whether to go on after the usual rounds.
    fn is_worth_it(&self, is_larger: bool) -> bool {
        self.refused && (!is_larger || self.amount < HOPELESS)
    }

    /// Smaller elements around the straightened edges and the crossings.
    /// They may be as small as it takes where the shape of the part is lost.
    fn demands(
        &self,
        solid: &SolidMesh<'_>,
        mesh: &QuadraticMesh,
        options: &MeshOptions,
        out: &mut Vec<SizeDemand>,
    ) {
        let before = out.len();
        self.places(mesh, options, out);
        // With longer elements the next mesh is made on the shorter part, and
        // the length across the straight piece is the one to change.
        let sizes = &solid.surface.size;
        if let Some(map) = sizes.map() {
            for demand in &mut out[before..] {
                let part = (0.75 * sizes.at(demand.at) / demand.reach).min(1.0);
                demand.size *= part;
                demand.reach *= part;
                demand.at = map.shorten(demand.at);
            }
        }
    }

    /// The same on the part as it is.
    pub(crate) fn places(
        &self,
        mesh: &QuadraticMesh,
        options: &MeshOptions,
        out: &mut Vec<SizeDemand>,
    ) {
        out.extend(mesh.straightened.iter().map(|s| demand(s, options)));
        for t in self.crossings.iter().flatten() {
            let [a, b, c, ..] = mesh.triangles[*t as usize];
            let [a, b, c] = [a, b, c].map(|v| mesh.positions[v as usize]);
            let longest = distance(a, b).max(distance(b, c)).max(distance(c, a));
            out.push(SizeDemand {
                at: a + ((b - a) + (c - a)) * (1.0 / 3.0),
                size: 0.5 * longest,
                reach: 0.5 * longest,
            });
        }
    }
}

/// Area between the straight edges and the surface.
fn missed(mesh: &QuadraticMesh) -> f64 {
    mesh.straightened.iter().map(|s| s.by * s.length).sum()
}

fn demand(s: &Straightened, options: &MeshOptions) -> SizeDemand {
    // An edge of half the length is half as far off the surface for its size.
    let part = (0.7 * WANTED_DENT / s.dent()).clamp(0.25, 0.7);
    let mut size = part * s.length;
    if s.dent() <= WANTED_DENT {
        size = size.max(FINEST * options.min_size);
    }
    SizeDemand {
        at: s.at,
        size,
        reach: 0.5 * s.length,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const fn usual(across: f64) -> Longer {
        Longer {
            across,
            ends: Ends::USUAL,
            bulge: None,
            places: Places::Facing,
        }
    }

    /// How many finished meshes with this fault there are in a search.
    fn tries(limit: usize, fault: impl Fn() -> MeshError) -> usize {
        let mut search = Search::new();
        // At the size asked for the fault is the answer.
        assert!(search.go_on(1.0, fault()).is_err());
        assert!(search.may_go_on(limit) && search.failure.is_none());
        search.factor = 2.0;
        while search.may_go_on(limit) {
            search.finished += 1;
            let factor = search.factor;
            search.go_on(factor, fault()).unwrap();
            assert!(search.factor > factor);
        }
        search.finished
    }

    #[test]
    fn meshes_that_lose_the_shape_end_the_search_sooner_the_larger_they_are() {
        let first = [0, 1];
        let crossing =
            || MeshError::BadSurface(SurfaceDefect::SelfIntersection { count: 1, first });
        let solid = [
            VolumeDefect::Inexact {
                filled: 1.0,
                exact: 2.0,
            },
            VolumeDefect::TooStraight {
                at: openfea_tetra::math::Point3([0.0; 3]),
                by: 1.0,
                length: 2.0,
            },
            VolumeDefect::Crossing { count: 1, first },
        ];
        // A node off its face is chance, and another size cures it.
        let off = || {
            MeshError::BadSurface(SurfaceDefect::OffSurface {
                node: 0,
                face: 0,
                distance: 1.0,
            })
        };
        assert_eq!(
            [2_000, 30_000].map(|limit| tries(limit, crossing)),
            [TRIES; 2]
        );
        assert_eq!(
            [100_000, 166_666].map(|limit| tries(limit, crossing)),
            [3, 2]
        );
        assert_eq!(
            solid.map(|fault| tries(166_666, || MeshError::BadVolume(fault))),
            [2; 3]
        );
        assert_eq!(tries(usize::MAX, crossing), 1);
        assert_eq!(tries(166_666, off), TRIES);
    }

    #[test]
    fn longer_elements_that_fail_do_not_end_the_search() {
        let first = [0, 1];
        let crossing =
            || MeshError::BadSurface(SurfaceDefect::SelfIntersection { count: 1, first });
        let mut search = Search::new();
        search.longer = Some(usual(1.0));
        // They fail at the size asked for. Other ends of the straight pieces
        // are tried, then larger elements.
        for tried in 1..=MISFITS {
            let factor = search.factor;
            assert!(search.go_on(factor, crossing()).is_ok());
            assert_eq!(search.factor > factor, tried > 1);
            assert_eq!(search.misfits, tried);
            let ends = (tried < MISFITS).then_some(Ends::SHORT);
            assert_eq!(search.longer.map(|l| l.ends), ends);
        }
        // The meshes with equal sides have all their tries left.
        assert_eq!(search.lost, 0);
        assert!(search.may_go_on(166_666));

        // If they had to be larger as well, across the pieces or everywhere,
        // equal sides can not do better, and the search ends at once.
        for (across, enlarged) in [(1.0, 1), (1.5, 0), (2.5, 1)] {
            let mut search = Search::new();
            search.longer = Some(usual(across));
            search.enlarged = enlarged;
            for _ in 0..MISFITS {
                assert!(search.may_go_on(166_666));
                assert!(search.go_on(search.factor, crossing()).is_ok());
            }
            assert!(!search.may_go_on(166_666));
            let told = search.refusal(166_666);
            assert!(matches!(
                told,
                MeshError::TooManyNodes { last: Some(_), .. }
            ));
        }

        // If those already failed at the size asked for, that is the answer.
        let mut search = Search::new();
        search.longer = Some(usual(1.0));
        search.misfits = MISFITS - 1;
        let solid = VolumeDefect::Crossing { count: 1, first };
        search.first = Some(MeshError::BadVolume(solid));
        let told = search.go_on(1.0, crossing());
        assert!(matches!(told, Err(MeshError::BadVolume(_))));
    }

    #[test]
    fn a_long_search_ends_and_sooner_if_a_larger_mesh_was_not_usable() {
        let mut search = Search::new();
        let ends = |search: &Search| [LATE - 1, LATE, WORK].map(|work| search.took_long(work));
        assert_eq!(ends(&search), [false, false, true]);
        let fault = || MeshError::BadVolume(VolumeDefect::Pieces { count: 2 });
        // What fails at the size asked for with longer elements says nothing
        // about larger ones.
        search.longer = Some(usual(1.0));
        search.go_on(1.0, fault()).unwrap();
        assert_eq!(ends(&search), [false, false, true]);
        search.go_on(2.0, fault()).unwrap();
        assert_eq!(ends(&search), [false, true, true]);
        assert!(matches!(
            search.refusal(166_666),
            MeshError::TooManyNodes { last: Some(_), .. }
        ));
    }

    #[test]
    fn meshes_with_longer_elements_that_are_too_flat_are_not_usable() {
        assert!(not_flat([0.3, 0.051, 0.9].into_iter()).is_ok());
        assert_eq!(
            not_flat([0.3, 0.04, 0.02, 0.9].into_iter()),
            Err(VolumeDefect::Flat { tet: 2, sicn: 0.02 })
        );
    }

    /// Whether the ends get shorter before the last step across.
    fn shortens_early(ends: f64) -> bool {
        let mut search = Search::new();
        assert!(!search.widens(2.0, 0.0));
        search.longer = Some(usual(1.0));
        let mut tried = vec![usual(1.0)];
        while search.widens(1.3, ends) {
            tried.extend(search.longer);
        }
        // Each is another try, the last one has the largest elements of all,
        // and the ends get shorter once.
        let grows = |w: &[Longer]| w[0].across < w[1].across && w[0].ends == w[1].ends;
        let shortens = |w: &[Longer]| w[0].across >= w[1].across && w[0].ends != w[1].ends;
        assert!(tried.windows(2).all(|w| grows(w) || shortens(w)));
        assert_eq!(tried.windows(2).filter(|w| shortens(w)).count(), 1);
        let last = tried.last().unwrap();
        assert_eq!((Some(&last.across), last.ends), (WIDER.last(), Ends::SHORT));
        let first = tried.iter().find(|l| l.ends == Ends::SHORT).unwrap();
        Some(&first.across) < WIDER.last()
    }

    #[test]
    fn the_size_across_grows_before_all_sizes_do() {
        // Early if there are many ends, and else as the last thing.
        assert!(shortens_early(0.4) && !shortens_early(0.1));
    }
}
