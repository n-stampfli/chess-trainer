pub fn float_repr(f: f64) -> String {
    if f.is_nan() { return "nan".into(); }
    if f.is_infinite() {
        return if f > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let mut sci = format!("{f:e}");
    // Of two shortest texts that are equally near, Python takes the correctly rounded one (half to even).
    let count =
        sci.split('e').next().unwrap_or("").bytes().filter(u8::is_ascii_digit).count();
    let rounded = format!("{f:.*e}", count.saturating_sub(1));
    if rounded != sci && rounded.parse() == Ok(f) { sci = rounded; }
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let (sign, mantissa) =
        mantissa.strip_prefix('-').map_or(("", mantissa), |m| ("-", m));
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    let n = digits.len() as i32;
    let body =
        if !(-4..16).contains(&exp) {
            let head = &digits[..1];
            let tail =
                if n > 1 {
                    format!(".{}", &digits[1..])
                } else { String::new() };
            format!("{head}{tail}e{}{:02}", if exp < 0 { '-' } else { '+' },
                exp.abs())
        } else if exp < 0 {
            format!("0.{}{digits}", "0".repeat((-exp - 1) as usize))
        } else if n <= exp + 1 {
            format!("{digits}{}.0", "0".repeat((exp + 1 - n) as usize))
        } else {
            format!("{}.{}", &digits[..(exp + 1) as usize],
                &digits[(exp + 1) as usize..])
        };
    format!("{sign}{body}")
}

pub fn round1(x: f64) -> f64 { format!("{x:.1}").parse().unwrap_or(x) }

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}


pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// date.isoformat() of a day number.
pub fn date_text(days: i64) -> String {
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn http_date() -> String {
    let now = now() as i64;
    let day = now.div_euclid(86400);
    let second = now.rem_euclid(86400);
    let (y, m, d) = crate::py::civil_from_days(day);
    let weekday =
        ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue",
                    "Wed"][day.rem_euclid(7) as usize];
    let month =
        ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct",
                    "Nov", "Dec"][(m - 1) as usize];
    format!("{weekday}, {d:02} {month} {y} {:02}:{:02}:{:02} GMT", second /
        3600, second / 60 % 60, second % 60)
}

pub fn now() -> f64 { std::time::UNIX_EPOCH.elapsed().unwrap().as_secs_f64() }
