//! Files that only changed folder: the same size, time and extension at a path the drive did not
//! have, and the old path gone. Same rules as `apps/agent-windows/src/move-detection.ts`.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;

use crate::state::Recorded;
use crate::text::split_extension;

type Key = (u64, u64, String);

fn key(size: f64, modified_ms: f64, relative: &str) -> Key {
    (
        size.to_bits(),
        modified_ms.to_bits(),
        split_extension(relative).1.to_lowercase(),
    )
}

/// What earlier scans noted, by what a moved file keeps.
pub struct Candidates(HashMap<Key, Vec<String>>);

impl Candidates {
    pub fn new(completed: &IndexMap<String, Recorded>) -> Self {
        let mut by_key: HashMap<Key, Vec<String>> = HashMap::new();
        for (path, noted) in completed {
            // Entries of old builds keep only the time: not enough to tell one file from another.
            if let Some(size) = noted.size.filter(|size| *size > 0.0) {
                by_key
                    .entry(key(size, noted.modified_ms, path))
                    .or_default()
                    .push(path.clone());
            }
        }
        Self(by_key)
    }

    /// Old paths the file now at `relative` may come from, whether or not they are gone.
    pub fn of(&self, relative: &str, size: u64, modified_ms: f64) -> Vec<String> {
        let found = self.0.get(&key(size as f64, modified_ms, relative));
        found
            .into_iter()
            .flatten()
            .filter(|old| *old != relative)
            .cloned()
            .collect()
    }
}

/// A path new to the catalog, and the old ones like it that are gone from the drive.
#[derive(Debug, Clone, PartialEq)]
pub struct Proposal {
    pub to: String,
    pub gone: Vec<String>,
}

fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or(".", |(folder, _)| folder)
}

fn name(path: &str) -> String {
    path.rsplit_once('/').map_or(path, |(_, name)| name).to_lowercase()
}

/// Which old path each new one came from (new, old). The folder change that more files share wins,
/// then the same file name; a tie moves nothing, and those files are read as new.
pub fn resolve(proposals: &[Proposal]) -> Vec<(String, String)> {
    let mut votes: HashMap<(&str, &str), usize> = HashMap::new();
    for proposal in proposals {
        for from in &proposal.gone {
            *votes.entry((folder(from), folder(&proposal.to))).or_default() += 1;
        }
    }
    struct Pair<'a> {
        to: &'a str,
        from: &'a str,
        score: (usize, bool),
    }
    let mut pairs: Vec<Pair> = proposals
        .iter()
        .flat_map(|proposal| {
            proposal
                .gone
                .iter()
                .map(move |from| (proposal.to.as_str(), from.as_str()))
        })
        .map(|(to, from)| Pair {
            to,
            from,
            score: (votes[&(folder(from), folder(to))], name(from) == name(to)),
        })
        .collect();
    // Stable, as in JavaScript: among equals the order of the walk decides.
    pairs.sort_by_key(|pair| std::cmp::Reverse(pair.score));
    let mut by_to: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut by_from: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, pair) in pairs.iter().enumerate() {
        by_to.entry(pair.to).or_default().push(index);
        by_from.entry(pair.from).or_default().push(index);
    }

    let mut moves = Vec::new();
    let (mut done_to, mut done_from) = (HashSet::new(), HashSet::new());
    for (index, pair) in pairs.iter().enumerate() {
        if done_to.contains(pair.to) || done_from.contains(pair.from) {
            continue;
        }
        let rival = |others: &[usize]| {
            others.iter().any(|other| {
                let rival = &pairs[*other];
                *other != index
                    && !done_to.contains(rival.to)
                    && !done_from.contains(rival.from)
                    && rival.score == pair.score
            })
        };
        let (for_old, for_new) = (rival(&by_from[pair.from]), rival(&by_to[pair.to]));
        if !for_old && !for_new {
            moves.push((pair.to.to_string(), pair.from.to_string()));
        }
        // Nobody gets an old path that two new ones want equally, nor a new one that two old ones fit.
        if for_old || !for_new {
            done_from.insert(pair.from);
        }
        if for_new || !for_old {
            done_to.insert(pair.to);
        }
    }
    moves
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolved(proposals: &[(&str, &[&str])]) -> Vec<(String, String)> {
        let proposals: Vec<Proposal> = proposals
            .iter()
            .map(|(to, gone)| Proposal {
                to: to.to_string(),
                gone: gone.iter().map(ToString::to_string).collect(),
            })
            .collect();
        let mut moves = resolve(&proposals);
        moves.sort();
        moves
    }

    fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
        expected
            .iter()
            .map(|(to, from)| (to.to_string(), from.to_string()))
            .collect()
    }

    #[test]
    fn a_renamed_folder_wins_over_a_coincidence() {
        let moves = resolved(&[
            ("B/1.mp4", &["A/1.mp4", "Z/9.mp4"]),
            ("B/2.mp4", &["A/2.mp4"]),
            ("B/3.mp4", &["A/3.mp4"]),
        ]);
        let expected = [("B/1.mp4", "A/1.mp4"), ("B/2.mp4", "A/2.mp4"), ("B/3.mp4", "A/3.mp4")];
        assert_eq!(moves, pairs(&expected));
    }

    #[test]
    fn a_renamed_and_copied_folder_moves_nothing() {
        assert!(resolved(&[("B/1.mp4", &["A/1.mp4"]), ("C/1.mp4", &["A/1.mp4"])]).is_empty());
        assert!(resolved(&[("B/x.mp4", &["A/1.mp4", "A/2.mp4"])]).is_empty());
        // The same name settles it.
        let moves = resolved(&[("B/2.mp4", &["A/1.mp4", "A/2.mp4"])]);
        assert_eq!(moves, pairs(&[("B/2.mp4", "A/2.mp4")]));
    }

    #[test]
    fn candidates_share_size_time_and_extension() {
        let noted = |modified_ms, size| Recorded { modified_ms, size };
        let completed = IndexMap::from([
            ("a/1.MP4".to_string(), noted(10.0, Some(5.0))),
            ("a/2.mov".to_string(), noted(10.0, Some(5.0))),
            ("a/old.mp4".to_string(), noted(10.0, None)),
            ("a/empty.mp4".to_string(), noted(10.0, Some(0.0))),
        ]);
        let candidates = Candidates::new(&completed);
        assert_eq!(candidates.of("b/1.mp4", 5, 10.0), ["a/1.MP4"]);
        assert!(candidates.of("a/1.MP4", 5, 10.0).is_empty());
        assert!(candidates.of("b/1.mp4", 6, 10.0).is_empty() && candidates.of("b/1.mp4", 0, 10.0).is_empty());
    }
}
