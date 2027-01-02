//! JavaScript's number rules, where the current engine's results depend on them.

use serde_json::Value;

/// `Math.round`: halves go up.
pub fn round(value: f64) -> f64 {
    let up = value.ceil();
    if up - 0.5 > value { up - 1.0 } else { up }
}

/// `value.toFixed(decimals)`: exact halves go up, where Rust's formatting picks the even digit.
pub fn to_fixed(value: f64, decimals: usize) -> String {
    let exact = format!("{value:.*}", decimals + 40);
    let tail = &exact[exact.len() - 40..];
    let is_half = tail.starts_with('5') && tail[1..].bytes().all(|digit| digit == b'0');
    let nudge = if is_half && value > 0.0 {
        0.25 / 10f64.powi(decimals as i32)
    } else {
        0.0
    };
    format!("{:.*}", decimals, value + nudge)
}

/// `Number(text)`.
pub fn number_from_str(text: &str) -> f64 {
    let text = text.trim();
    if text.is_empty() {
        return 0.0;
    }
    // Rust also reads "inf", "nan" and "infinity"; JavaScript only "Infinity".
    if text
        .bytes()
        .any(|byte| byte.is_ascii_alphabetic() && !byte.eq_ignore_ascii_case(&b'e'))
    {
        return match text {
            "Infinity" | "+Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            _ => f64::NAN,
        };
    }
    text.parse().unwrap_or(f64::NAN)
}

/// `Number(value)`, with `None` for `undefined`.
pub fn number(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(text)) => number_from_str(text),
        Some(_) => f64::NAN,
    }
}

/// `Number(value) || null`.
pub fn number_or_none(value: Option<&Value>) -> Option<f64> {
    Some(number(value)).filter(|number| *number != 0.0 && !number.is_nan())
}

/// A field that is neither missing nor null, as `??` sees it.
pub fn present<'a>(object: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    object
        .and_then(|object| object.get(key))
        .filter(|value| !value.is_null())
}

/// A whole number as JSON writes it in JavaScript: `30`, not `30.0`.
pub fn json_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

/// `new Date(text).getTime()` for what `toISOString` writes, which is how the server tells dates.
pub fn date_ms(text: &str) -> Option<f64> {
    let (date, time) = text.strip_suffix('Z')?.split_once('T')?;
    let (time, thousandths) = time.split_once('.')?;
    let numbers = |text: &str, mark: char| -> Option<[i64; 3]> {
        let parts: Option<Vec<i64>> = text.split(mark).map(|part| part.parse().ok()).collect();
        parts?.try_into().ok()
    };
    if thousandths.len() != 3 {
        return None;
    }
    let ([year, month, day], [hour, minute, second]) = (numbers(date, '-')?, numbers(time, ':')?);
    if !(1..=12).contains(&month) {
        return None;
    }
    // Days since 1970, counting years from March so that a leap day is the last one.
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days =
        year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + (month * 153 + 2) / 5 + day
            - 719_469;
    let seconds = days * 86_400 + hour * 3_600 + minute * 60 + second;
    Some((seconds * 1000 + thousandths.parse::<i64>().ok()?) as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_and_prints_like_javascript() {
        assert_eq!(round(1_700_000_000_123.6), 1_700_000_000_124.0);
        assert_eq!(round(1_700_000_000_123.5), 1_700_000_000_124.0);
        assert_eq!(round(1_700_000_000_123.4), 1_700_000_000_123.0);
        assert_eq!(round(-1.5), -1.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        // Checked in Node: (0.25).toFixed(1), (0.75).toFixed(1), (1.005).toFixed(2), (12).toFixed(1)
        assert_eq!(to_fixed(0.25, 1), "0.3");
        assert_eq!(to_fixed(0.75, 1), "0.8");
        assert_eq!(to_fixed(1.005, 2), "1.00");
        assert_eq!(to_fixed(12.0, 1), "12.0");
        assert_eq!(to_fixed(0.0625, 3), "0.063");
    }

    #[test]
    fn reads_numbers_like_javascript() {
        assert_eq!(number_from_str(" 12.5 "), 12.5);
        assert_eq!(number_from_str(""), 0.0);
        assert!(number_from_str("N/A").is_nan());
        assert!(number_from_str("nan").is_nan());
        assert!(number_from_str("inf").is_nan());
        assert_eq!(number_from_str("1e3"), 1000.0);
        assert_eq!(number_or_none(Some(&Value::from("0"))), None);
        assert_eq!(number_or_none(None), None);
    }
    #[test]
    fn reads_the_servers_dates() {
        // Checked in Node: new Date(text).getTime()
        for (text, ms) in [
            ("1970-01-01T00:00:00.000Z", 0.0),
            ("2024-02-29T23:59:59.999Z", 1_709_251_199_999.0),
            ("2023-11-14T22:13:20.124Z", 1_700_000_000_124.0),
            ("2000-03-01T00:00:00.000Z", 951_868_800_000.0),
            ("1969-12-31T23:59:59.999Z", -1.0),
            ("2106-02-07T06:28:15.500Z", 4_294_967_295_500.0),
        ] {
            assert_eq!(date_ms(text), Some(ms), "{text}");
        }
        for text in ["", "2024-02-29", "2024-02-29T23:59:59Z", "x-01-01T00:00:00.000Z"] {
            assert_eq!(date_ms(text), None, "{text}");
        }
    }
}
