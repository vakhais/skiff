//! Calendar rules belong to the execution computer. SQLite uses the OS local
//! clock on both platforms. Advance dates, not fixed 24-hour UTC intervals.
use super::*;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

const INVALID: &str = "예약 날짜와 시각을 확인하세요.";
const DAY: i64 = 86_400;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Repeat {
    Once,
    Daily,
    Weekdays,
    Weekly,
    Interval,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Missed {
    Once,
    Skip,
    Each,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Overlap {
    Queue,
    Skip,
    Parallel,
    Replace,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Rule {
    pub repeat: Repeat,
    time: String,
    date: Option<String>,
    weekday: Option<i64>,
    minutes: Option<i64>,
    pub grace: i64,
    pub missed: Missed,
    pub overlap: Overlap,
}

fn unix(db: &Connection, seconds: i64, local: bool) -> R<i64> {
    let modifier = if local { "localtime" } else { "utc" };
    db.query_row(
        "SELECT unixepoch(?1,'unixepoch',?2)",
        params![seconds, modifier],
        |q| q.get(0),
    )
    .map_err(err)
}

impl Rule {
    fn seconds(&self) -> R<i64> {
        let bytes = self.time.as_bytes();
        if bytes.len() != 5
            || bytes[2] != b':'
            || !bytes[..2].iter().chain(&bytes[3..]).all(u8::is_ascii_digit)
        {
            return Err(INVALID.into());
        }
        let hour = self.time[..2].parse::<i64>().map_err(err)?;
        let minute = self.time[3..].parse::<i64>().map_err(err)?;
        if hour > 23 || minute > 59 {
            return Err(INVALID.into());
        }
        Ok((hour * 60 + minute) * 60)
    }
    fn one_time(&self, db: &Connection) -> R<i64> {
        let date = self
            .date
            .as_deref()
            .filter(|s| s.len() == 10)
            .ok_or(INVALID)?;
        let stamp = format!("{date} {}:00", self.time);
        let (due, back): (Option<i64>, Option<String>) = db
            .query_row(
                "SELECT unixepoch(?1,'utc'),datetime(?1,'utc','localtime')",
                [&stamp],
                |q| Ok((q.get(0)?, q.get(1)?)),
            )
            .map_err(err)?;
        if back.as_deref() != Some(&stamp) {
            return Err(INVALID.into());
        }
        due.ok_or_else(|| INVALID.into())
    }
    pub(super) fn first(&self, db: &Connection, now: i64) -> R<i64> {
        self.seconds()?;
        if !(1..=1440).contains(&self.grace)
            || (self.repeat == Repeat::Weekly && !self.weekday.is_some_and(|d| (0..7).contains(&d)))
            || (self.repeat == Repeat::Interval
                && !self.minutes.is_some_and(|m| (1..=1440).contains(&m)))
        {
            return Err(INVALID.into());
        }
        if self.repeat == Repeat::Once {
            return self.one_time(db);
        }
        self.after(db, now)?.ok_or_else(|| INVALID.into())
    }
    pub(super) fn after(&self, db: &Connection, at: i64) -> R<Option<i64>> {
        match self.repeat {
            Repeat::Once => return Ok(None),
            Repeat::Interval => return Ok(Some(at + self.minutes.ok_or(INVALID)? * 60)),
            _ => {}
        }
        let offset = self.seconds()?;
        let today = unix(db, at, true)?.div_euclid(DAY);
        for day in today..=today + 14 {
            let weekday = (day + 4).rem_euclid(7);
            if (self.repeat == Repeat::Weekly && Some(weekday) != self.weekday)
                || (self.repeat == Repeat::Weekdays && !(1..=5).contains(&weekday))
            {
                continue;
            }
            // Pick one instant even if the wall time repeats. A nonexistent
            // time in the spring is skipped instead of running an hour early.
            let local = day * DAY + offset;
            let next = unix(db, local, false)?;
            if next > at && unix(db, next, true)? == local {
                return Ok(Some(next));
            }
        }
        Err(INVALID.into())
    }
    pub(super) fn catch_up(&self, db: &Connection, due: i64, cutoff: i64) -> R<Option<i64>> {
        if due >= cutoff {
            return Ok(Some(due));
        }
        if self.repeat == Repeat::Interval {
            let step = self.minutes.ok_or(INVALID)? * 60;
            return Ok(Some(due + (cutoff - due + step - 1) / step * step));
        }
        self.after(db, cutoff - 1)
    }
}
