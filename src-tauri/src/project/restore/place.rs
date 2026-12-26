//! Where the lines of a change went in a text that was edited since. It is not
//! enough that Git merges without a conflict: a merge puts a change somewhere,
//! this has to know that it is the right place and the only one.
use super::super::select::{Block, Desk, Part, Patch, Span};
use super::*;

/// What becomes of one block.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(in crate::project) enum Fate {
    Ready,
    /// Somebody took it back before.
    Already,
    Not(&'static str),
}
impl Fate {
    pub(in crate::project) fn word(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Already => "already",
            Self::Not(why) => why,
        }
    }
}
/// Steps of 64 comparisons for one file. More than any real text needs.
const WORK: usize = 200_000_000;

/// Takes the blocks out of `c`, which was made from `b`, which a run made from
/// `a`. `diffs`: how b and c differ, None when they do not. No text: at least
/// one block has no certain place.
pub(in crate::project) fn carry(desk: &Desk, a: &[u8], b: &[u8], c: &[u8], diffs: &Option<(Patch, Patch)>, blocks: &[&Block]) -> Result<(Vec<Fate>, Option<Vec<u8>>)> {
    let texts = Texts::new(split(a), split(b), split(c));
    let (mut put, mut budget): (Vec<(Span, Part)>, usize) = (vec![], WORK);
    let mut fates: Vec<Fate> = blocks.iter().map(|x| {
        let mut fate = Fate::Already;
        for p in &x.parts {
            let (a, b) = narrow(&texts.a, p.a, &texts.b, p.b);
            let p = Part { a, b };
            match texts.place(p, diffs.as_ref(), &mut budget) {
                Ok(None) => {}
                Ok(Some(at)) => {
                    put.push((at, p));
                    if fate == Fate::Already { fate = Fate::Ready; }
                }
                Err(why) => return Fate::Not(why),
            }
        }
        fate
    }).collect();
    if fates.iter().any(|f| matches!(f, Fate::Not(_))) {
        return Ok((fates, None));
    }
    put.sort_by_key(|p| p.0);
    let spliced = |lines: &[&[u8]], at: fn(&(Span, Part)) -> Span| {
        let (mut out, mut from) = (vec![], 0);
        for p in &put {
            out.extend(lines[from..at(p).0].concat());
            out.extend(texts.a[p.1.a.0..p.1.a.1].concat());
            from = at(p).1;
        }
        out.extend(lines[from..].concat());
        out
    };
    let text = spliced(&texts.c, |p| p.0);
    if diffs.is_some() && !put.is_empty() {
        // Git has to come to the same text by its own way.
        let why = match desk.merge(c, b, &spliced(&texts.b, |p| p.1.b))? {
            Some(merged) if merged == text => return Ok((fates, Some(text))),
            Some(_) => "ambiguous",
            None => "overlap",
        };
        fates.iter_mut().filter(|f| **f == Fate::Ready).for_each(|f| *f = Fate::Not(why));
        return Ok((fates, None));
    }
    Ok((fates, Some(text)))
}

/// Without the lines both sides have in common at the ends: Git may name more
/// than what differs.
fn narrow(x: &[&[u8]], mut a: Span, y: &[&[u8]], mut b: Span) -> (Span, Span) {
    while a.0 < a.1 && b.0 < b.1 && x[a.0] == y[b.0] { (a.0, b.0) = (a.0 + 1, b.0 + 1); }
    while a.0 < a.1 && b.0 < b.1 && x[a.1 - 1] == y[b.1 - 1] { (a.1, b.1) = (a.1 - 1, b.1 - 1); }
    (a, b)
}
struct Texts<'a> {
    a: Vec<&'a [u8]>,
    b: Vec<&'a [u8]>,
    c: Vec<&'a [u8]>,
    /// The lines of b and c as numbers.
    ids: (Vec<u32>, Vec<u32>),
}
impl<'a> Texts<'a> {
    fn new(a: Vec<&'a [u8]>, b: Vec<&'a [u8]>, c: Vec<&'a [u8]>) -> Self {
        let mut known: HashMap<&[u8], u32> = HashMap::new();
        let mut number = |lines: &[&'a [u8]]| lines.iter().map(|l| { let n = known.len() as u32; *known.entry(l).or_insert(n) }).collect::<Vec<_>>();
        let ids = (number(&b), number(&c));
        Self { a, b, c, ids }
    }
    /// Where the lines the run left are in c. None: they are not there any
    /// more, and what it found is in their place.
    fn place(&self, p: Part, diffs: Option<&(Patch, Patch)>, budget: &mut usize) -> std::result::Result<Option<Span>, &'static str> {
        if self.a[p.a.0..p.a.1] == self.b[p.b.0..p.b.1] {
            return Ok(None);
        }
        let Some((one, two)) = diffs else { return Ok(Some(p.b)) };
        let (one, two) = (self.seen(p, one), self.seen(p, two));
        let ((one, up1, down1), (two, up2, down2)) = match (one?, two?) {
            (None, None) => return Ok(None),
            (Some(x), Some(y)) => (x, y),
            _ => return Err("ambiguous"),
        };
        if one != two {
            return Err("ambiguous");
        }
        // The part with up to three lines around it, as far as both agree that
        // nothing changed there.
        let (up, down) = (up1.min(up2).min(3), down1.min(down2).min(3));
        let (from, at, n) = (p.b.0 - up, one - up, up + (p.b.1 - p.b.0) + down);
        if n == 0 || !self.only(from, at, n, budget) {
            return Err("ambiguous");
        }
        Ok(Some((one, one + p.b.1 - p.b.0)))
    }
    /// The same by one diff, with the unchanged lines before and after. A
    /// change next to the part counts as one in it: which of the two came first
    /// cannot be told.
    fn seen(&self, p: Part, diff: &Patch) -> std::result::Result<Option<(usize, usize, usize)>, &'static str> {
        if diff.partial {
            return Err("ambiguous");
        }
        let hunks = diff.hunks.iter().map(|h| narrow(&self.b, h.a, &self.c, h.b)).filter(|(b, c)| b.0 < b.1 || c.0 < c.1);
        if hunks.clone().any(|(b, c)| self.undoes(p, b, c)) {
            return Ok(None);
        }
        let (mut up, mut down, mut moved) = (p.b.0, self.b.len() - p.b.1, 0isize);
        for (b, c) in hunks {
            if b.1 < p.b.0 {
                moved += (c.1 - c.0) as isize - (b.1 - b.0) as isize;
                up = p.b.0 - b.1;
            } else if b.0 > p.b.1 {
                down = down.min(b.0 - p.b.1);
            } else {
                return Err(if self.slides(p, b, c) { "ambiguous" } else { "overlap" });
            }
        }
        Ok(Some(((p.b.0 as isize + moved) as usize, up, down)))
    }
    /// Whether lines that came or went next to the part could as well have come
    /// or gone somewhere else, since the ones there read the same.
    fn slides(&self, p: Part, b: Span, c: Span) -> bool {
        let (text, (from, to)) = if b.0 == b.1 { (&self.c, c) } else if c.0 == c.1 { (&self.b, b) } else { return false };
        (b.1 == p.b.0 || b.0 == p.b.1) && (from > 0 && text[from - 1] == text[to - 1] || to < text.len() && text[from] == text[to])
    }
    /// Whether changing `b` to `c` is exactly taking the part back. Repeated
    /// lines can name the same change by other lines.
    fn undoes(&self, p: Part, b: Span, c: Span) -> bool {
        if (b.1 - b.0) + (p.a.1 - p.a.0) != (c.1 - c.0) + (p.b.1 - p.b.0) {
            return false;
        }
        let (lo, hi) = (b.0.min(p.b.0), b.1.max(p.b.1));
        let (part, hunk) = (&self.a[p.a.0..p.a.1], &self.c[c.0..c.1]);
        self.b[lo..p.b.0].iter().chain(part).chain(&self.b[p.b.1..hi]).eq(self.b[lo..b.0].iter().chain(hunk).chain(&self.b[b.1..hi]))
    }
    /// Whether these `n` lines of b, which are at `at` in c, could not be meant
    /// by any other place: neither do they fit somewhere else in c, nor does
    /// another place in b fit there, without giving up lines that are the same.
    fn only(&self, from: usize, at: usize, n: usize, budget: &mut usize) -> bool {
        let (b, c) = &self.ids;
        let text = &b[from..from + n];
        let other = |lines: &[u32], own: usize| (0..(lines.len() + 1).saturating_sub(n)).filter(|i| *i != own && lines[*i..*i + n] == *text).collect::<Vec<_>>();
        let (in_c, in_b) = (other(c, at), other(b, from));
        if in_c.is_empty() && in_b.is_empty() {
            return true;
        }
        let Some(most) = common(b, c, budget) else { return false };
        let mut fits = |from: usize, at: usize| match (common(&b[..from], &c[..at], budget), common(&b[from + n..], &c[at + n..], budget)) {
            (Some(x), Some(y)) => x + n + y >= most,
            _ => true,
        };
        !in_c.into_iter().any(|x| fits(from, x)) && !in_b.into_iter().any(|x| fits(x, at))
    }
}
/// The number of lines two texts have in common, in order. None: too much to
/// compare.
fn common(a: &[u32], b: &[u32], budget: &mut usize) -> Option<usize> {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[head..], &b[head..]);
    let tail = a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[..a.len() - tail], &b[..b.len() - tail]);
    let words = b.len().div_ceil(64);
    *budget = budget.checked_sub(a.len().checked_mul(words)?)?;
    let mut at: HashMap<u32, Vec<usize>> = HashMap::new();
    for (i, x) in b.iter().enumerate() { at.entry(*x).or_default().push(i); }
    // One bit for each line of b, cleared where the common part grows.
    let (mut v, mut m) = (vec![u64::MAX; words], vec![0u64; words]);
    for x in a {
        let Some(places) = at.get(x) else { continue };
        for i in places { m[i / 64] |= 1 << (i % 64); }
        let mut carry = false;
        for (v, m) in v.iter_mut().zip(&m) {
            let u = *v & m;
            let (sum, over) = v.overflowing_add(u);
            let (sum, more) = sum.overflowing_add(carry as u64);
            carry = over || more;
            *v = sum | (*v & !m);
        }
        for i in places { m[i / 64] = 0; }
    }
    let grown = (0..b.len()).filter(|i| v[i / 64] >> (i % 64) & 1 == 0).count();
    Some(head + grown + tail)
}

#[cfg(test)]
mod tests;
