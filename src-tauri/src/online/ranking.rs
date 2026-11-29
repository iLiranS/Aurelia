use std::collections::HashMap;

use crate::online::types::OnlineMidiResult;

/// Normalizes a title or query: lowercase, strip `.mid`/`.midi` suffix, and collapse
/// non-alphanumeric characters into single spaces.
pub fn normalize_text(input: &str) -> String {
    let lower = input.trim().to_ascii_lowercase();
    let stripped = lower
        .strip_suffix(".midi")
        .or_else(|| lower.strip_suffix(".mid"))
        .unwrap_or(&lower);

    let mut out = String::with_capacity(stripped.len());
    let mut prev_space = true;
    for ch in stripped.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }

    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn score_item(norm_query: &str, query_tokens: &[&str], item: &OnlineMidiResult) -> f64 {
    let norm_title = normalize_text(&item.title);
    let norm_composer = item
        .composer_or_artist
        .as_deref()
        .map(normalize_text)
        .unwrap_or_default();

    // 1. Title Match (0-50 pts)
    let title_score = if !norm_query.is_empty() && norm_title == norm_query {
        50.0
    } else if !norm_query.is_empty() && norm_title.starts_with(norm_query) {
        42.0
    } else if !norm_query.is_empty() && norm_title.contains(norm_query) {
        35.0
    } else if !query_tokens.is_empty() {
        let combined = if norm_composer.is_empty() {
            norm_title.clone()
        } else {
            format!("{norm_composer} {norm_title}")
        };
        let combined_tokens: Vec<&str> = combined.split_whitespace().collect();
        let matched = query_tokens
            .iter()
            .filter(|qt| combined_tokens.iter().any(|ct| ct.contains(*qt)))
            .count();

        if matched == query_tokens.len() {
            28.0
        } else {
            20.0 * (matched as f64 / query_tokens.len() as f64)
        }
    } else {
        0.0
    };

    // 2. Piano Relevance (0-15 pts)
    let instrument_lower = item
        .instrument
        .as_deref()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let title_lower = item.title.to_ascii_lowercase();
    let piano_score =
        if instrument_lower.contains("piano") || instrument_lower.contains("keyboard") {
            15.0
        } else if title_lower.contains("piano") || title_lower.contains("solo") {
            10.0
        } else {
            0.0
        };

    // 3. Popularity (0-15 pts)
    let popularity_score = match item.popularity {
        Some(n) => ((n as f64 + 1.0).log10() * 3.5).min(15.0),
        None => 5.0,
    };

    // 4. Metadata Completeness (0-5 pts)
    let mut metadata_score = 0.0;
    if item
        .composer_or_artist
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        metadata_score += 2.5;
    }
    if item
        .download_url
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || item.file_size_bytes.is_some()
    {
        metadata_score += 2.5;
    }

    (title_score + piano_score + popularity_score + metadata_score).clamp(0.0, 100.0)
}

/// Scores items against `query`, keeps the highest-scoring entry per `(source_id, normalized_title)`,
/// and sorts descending by `rank_score` (tie-break ascending by lowercase title).
pub fn rank_and_dedupe(query: &str, items: Vec<OnlineMidiResult>) -> Vec<OnlineMidiResult> {
    let norm_query = normalize_text(query);
    let query_tokens: Vec<&str> = norm_query.split_whitespace().collect();

    let mut deduped: HashMap<(String, String), OnlineMidiResult> = HashMap::with_capacity(items.len());

    for mut item in items {
        item.rank_score = score_item(&norm_query, &query_tokens, &item);
        let norm_title = normalize_text(&item.title);
        let dedupe_title = if norm_title.is_empty() {
            item.id.clone()
        } else {
            norm_title
        };
        let key = (item.source_id.clone(), dedupe_title);

        match deduped.get(&key) {
            Some(existing) if existing.rank_score >= item.rank_score => {}
            _ => {
                deduped.insert(key, item);
            }
        }
    }

    let mut ranked: Vec<OnlineMidiResult> = deduped.into_values().collect();
    ranked.sort_by(|a, b| {
        b.rank_score
            .total_cmp(&a.rank_score)
            .then_with(|| a.title.to_ascii_lowercase().cmp(&b.title.to_ascii_lowercase()))
            .then_with(|| a.source_id.cmp(&b.source_id))
            .then_with(|| a.id.cmp(&b.id))
    });
    ranked
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_item(id: &str, source_id: &str, title: &str) -> OnlineMidiResult {
        OnlineMidiResult {
            id: id.to_string(),
            source_id: source_id.to_string(),
            source_name: source_id.to_string(),
            title: title.to_string(),
            page_url: format!("https://example.com/{id}"),
            download_url: None,
            composer_or_artist: None,
            instrument: None,
            file_size_bytes: None,
            popularity: None,
            license: None,
            rank_score: 0.0,
        }
    }

    #[test]
    fn exact_title_beats_partial_match() {
        let exact = make_item("1", "bitmidi", "Clair de Lune.mid");
        let starts = make_item("2", "bitmidi", "Clair de Lune Remix");
        let partial = make_item("3", "bitmidi", "Debussy Suite - Lune");

        let ranked = rank_and_dedupe("Clair de Lune", vec![partial, starts, exact]);
        assert_eq!(ranked.len(), 3);
        assert_eq!(ranked[0].id, "1");
        assert_eq!(ranked[1].id, "2");
        assert_eq!(ranked[2].id, "3");
        assert!(ranked[0].rank_score > ranked[1].rank_score);
        assert!(ranked[1].rank_score > ranked[2].rank_score);
    }

    #[test]
    fn piano_instrument_boost_works() {
        let mut piano = make_item("1", "mutopia", "Nocturne Op 9 No 2");
        piano.instrument = Some("Piano".to_string());

        let mut orchestra = make_item("2", "internet_archive", "Nocturne Op 9 No 2");
        orchestra.instrument = Some("Orchestra".to_string());

        let ranked = rank_and_dedupe("Nocturne Op 9 No 2", vec![orchestra, piano]);
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].id, "1");
        assert!((ranked[0].rank_score - ranked[1].rank_score - 15.0).abs() < 1e-6);
    }

    #[test]
    fn missing_popularity_gets_neutral_baseline() {
        let none_pop = make_item("1", "mutopia", "Gymnopedie No 1");
        let mut zero_pop = make_item("2", "bitmidi", "Gymnopedie No 1");
        zero_pop.popularity = Some(0);
        let mut high_pop = make_item("3", "internet_archive", "Gymnopedie No 1");
        high_pop.popularity = Some(10_000);

        let ranked = rank_and_dedupe("Gymnopedie No 1", vec![zero_pop, none_pop, high_pop]);
        assert_eq!(ranked.len(), 3);
        // high_pop (~14.0) > none_pop (5.0) > zero_pop (0.0)
        assert_eq!(ranked[0].id, "3");
        assert_eq!(ranked[1].id, "1");
        assert_eq!(ranked[2].id, "2");
    }

    #[test]
    fn duplicates_within_same_source_collapse_cleanly() {
        let low = make_item("low", "bitmidi", "Fur Elise.mid");
        let mut high = make_item("high", "bitmidi", "Fur Elise");
        high.composer_or_artist = Some("Beethoven".to_string());
        high.popularity = Some(500);

        let other_source = make_item("other", "mutopia", "Fur Elise");

        let ranked = rank_and_dedupe("Fur Elise", vec![low, high, other_source]);
        assert_eq!(ranked.len(), 2);
        assert!(ranked.iter().any(|r| r.source_id == "bitmidi" && r.id == "high"));
        assert!(ranked.iter().any(|r| r.source_id == "mutopia" && r.id == "other"));
    }
}
