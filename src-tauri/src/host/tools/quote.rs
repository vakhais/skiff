//! Which part of a live terminal is output, and not what was typed into it.
//! A terminal echoes keys into the same stream. Only the marks of a shell's
//! line editor tell the two apart: `?2004l` or `OSC 133;C` once a line was
//! accepted, `?2004h` or `OSC 133;A` when the next one is edited. A shell
//! without them has nothing to quote. Whatever is uncertain ends the output:
//! any key, a new size, or a screen that is drawn instead of printed.
use std::{collections::VecDeque, time::{Duration, Instant}};

const CAP: usize = 256 * 1024;
/// A line editor that was silent this long has no keys left to echo.
const QUIET: Duration = Duration::from_secs(1);

#[derive(Default)]
enum Seq {
    #[default]
    Text,
    Escape,
    /// The byte after it belongs to it.
    Skip,
    Csi(Vec<u8>),
    /// OSC, or another string that is only skipped. `true` after its ESC.
    Str(bool, Vec<u8>, bool),
}

pub(super) struct Quote {
    seq: Seq,
    /// The line editor reads the keys now.
    editing: bool,
    /// Keys were typed ahead. Their echo may come at any later time.
    debt: bool,
    /// Exactly one line was accepted and nothing typed since.
    ready: bool,
    open: bool,
    cr: bool,
    blank: Blank,
    last: Instant,
    spans: VecDeque<Vec<u8>>,
}
/// zsh clears an unfinished line before its hooks and its prompt: blanks over
/// the rest of the line, a return, blanks again and another return.
#[derive(Clone, Copy, Default, PartialEq)]
enum Blank {
    #[default]
    No,
    Run(usize),
    Returned,
    Again,
}
const BLANKS: usize = 7;
impl Default for Quote {
    fn default() -> Self {
        Self { seq: Seq::Text, editing: false, debt: false, ready: false, open: false, cr: false, blank: Blank::No, last: Instant::now(), spans: VecDeque::new() }
    }
}
impl Quote {
    /// Before the keys are written, so that their echo comes later.
    pub(super) fn typed(&mut self, keys: &[u8]) {
        self.typed_at(keys, Instant::now())
    }
    fn typed_at(&mut self, keys: &[u8], now: Instant) {
        self.close();
        let quiet = now.saturating_duration_since(self.last) >= QUIET;
        self.debt = !self.editing || self.ready || self.debt && !quiet;
        let lines = keys.iter().filter(|b| matches!(b, b'\r' | b'\n')).count();
        self.debt |= lines > 1;
        self.ready = !self.debt && lines == 1 && matches!(keys.last(), Some(b'\r' | b'\n'));
    }
    /// The terminal may draw its whole screen again, with the typed lines.
    pub(super) fn resized(&mut self) {
        self.close();
        self.ready = false;
    }
    fn close(&mut self) {
        self.open = false;
        self.cr = false;
        self.blank = Blank::No;
    }
    /// The end of the prompt, while its start was never told: somebody replaced
    /// the prompt, and its text is mixed into what was printed before.
    fn prompted(&mut self) {
        if self.open {
            self.spans.pop_back();
        }
        self.prompt();
    }
    fn prompt(&mut self) {
        self.close();
        self.editing = true;
        self.ready = false;
    }
    fn accepted(&mut self) {
        self.editing = false;
        if std::mem::take(&mut self.ready) && !self.debt {
            self.open = true;
            self.cr = false;
            self.spans.push_back(vec![]);
        }
    }
    pub(super) fn printed(&mut self, bytes: &[u8]) {
        self.last = Instant::now();
        for b in bytes {
            self.byte(*b);
        }
        while self.spans.iter().map(Vec::len).sum::<usize>() > CAP {
            if self.spans.len() > 1 {
                self.spans.pop_front();
            } else {
                let span = &mut self.spans[0];
                let half = span.len() / 2;
                let end = span[half..].iter().position(|b| *b == b'\n').map_or(span.len(), |n| half + n + 1);
                span.drain(..end);
            }
        }
        while self.spans.len() > 64 {
            self.spans.pop_front();
        }
    }
    fn byte(&mut self, b: u8) {
        self.seq = match std::mem::take(&mut self.seq) {
            Seq::Text if b == 0x1b => Seq::Escape,
            Seq::Text => {
                self.text(b);
                Seq::Text
            }
            Seq::Skip => Seq::Text,
            Seq::Escape => match b {
                b'[' => Seq::Csi(vec![]),
                b']' => Seq::Str(true, vec![], false),
                b'P' | b'X' | b'^' | b'_' => Seq::Str(false, vec![], false),
                b'(' | b')' | b'*' | b'+' => Seq::Skip,
                b'=' | b'>' | b'\\' => Seq::Text,
                _ => {
                    self.close();
                    Seq::Text
                }
            },
            Seq::Csi(mut args) => match b {
                0x40..=0x7e => {
                    self.control(&args, b);
                    Seq::Text
                }
                _ if args.len() < 64 => {
                    args.push(b);
                    Seq::Csi(args)
                }
                _ => {
                    self.close();
                    Seq::Text
                }
            },
            Seq::Str(osc, text, escaped) if b == 0x07 || escaped && b == b'\\' => {
                if osc {
                    self.mark(&text);
                }
                Seq::Text
            }
            Seq::Str(osc, mut text, _) => {
                if text.len() < 64 {
                    text.push(b);
                }
                Seq::Str(osc, text, b == 0x1b)
            }
        };
    }
    fn mark(&mut self, text: &[u8]) {
        match text.strip_prefix(b"133;").and_then(|v| v.first()) {
            Some(b'A') => self.prompt(),
            Some(b'B') => self.prompted(),
            Some(b'C') => self.accepted(),
            Some(b'D') => self.close(),
            _ => (),
        }
    }
    fn control(&mut self, args: &[u8], end: u8) {
        let args = std::str::from_utf8(args).unwrap_or("?");
        match (end, args) {
            (b'h' | b'l', _) => {
                let modes: Vec<_> = args.trim_start_matches('?').split(';').collect();
                if args.starts_with('?') && modes.contains(&"2004") {
                    if end == b'h' { self.prompt() } else { self.accepted() }
                } else if !modes.iter().all(|m| matches!(*m, "1" | "7" | "12" | "25" | "1004" | "2026" | "9001")) {
                    self.close();
                }
            }
            (b'm' | b'n' | b'c' | b'q' | b't' | b'u' | b'X', _) | (b'K', "" | "0") => (),
            // Windows writes a run of spaces as one step to the right.
            (b'C', _) if self.open => match args.parse::<usize>() {
                Ok(n @ 1..=500) => (0..n).for_each(|_| self.text(b' ')),
                _ if args.is_empty() => self.text(b' '),
                _ => self.close(),
            },
            _ => self.close(),
        }
    }
    fn text(&mut self, b: u8) {
        if !self.open {
            return;
        }
        self.blank = match (self.blank, b) {
            (Blank::Run(n), b' ') => Blank::Run(n + 1),
            (Blank::Returned | Blank::Again, b' ') => Blank::Again,
            (_, b' ') => Blank::Run(1),
            (Blank::Run(BLANKS..), b'\r') => Blank::Returned,
            (Blank::Again, b'\r') => {
                // What the shell cleared is not known to be output.
                if let Some(span) = self.spans.back_mut() {
                    let line = span.iter().rposition(|b| *b == b'\n').map_or(0, |n| n + 1);
                    span.truncate(line);
                }
                return self.close();
            }
            _ => Blank::No,
        };
        let Some(span) = self.spans.back_mut() else { return };
        if b == b'\r' {
            self.cr = true;
            return;
        }
        // Printed over: only what the line showed in the end.
        if std::mem::take(&mut self.cr) && b != b'\n' {
            let line = span.iter().rposition(|b| *b == b'\n').map_or(0, |n| n + 1);
            span.truncate(line);
        }
        match b {
            0x08 => {
                while span.last().is_some_and(|b| b & 0xc0 == 0x80) {
                    span.pop();
                }
                if span.last().is_some_and(|b| *b != b'\n') {
                    span.pop();
                }
            }
            b'\n' | b'\t' | 0x20..=0x7e | 0x80.. => span.push(b),
            _ => (),
        }
    }
    /// The selected text, if it was printed as one piece of output.
    pub(super) fn find(&self, selected: &str) -> Option<String> {
        let selected = tidy(selected);
        let wanted = selected.trim_matches('\n');
        if wanted.trim().is_empty() || wanted.contains('\u{fffd}') {
            return None;
        }
        self.spans.iter().any(|s| tidy(&String::from_utf8_lossy(s)).contains(wanted)).then(|| wanted.to_owned())
    }
}
/// A selection has no blanks at the ends of its lines.
fn tidy(text: &str) -> String {
    text.replace("\r\n", "\n").split('\n').map(str::trim_end).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDIT: &[u8] = b"\x1b[?2004h$ ";
    const RUN: &[u8] = b"\r\n\x1b[?2004l\r";
    /// A line at the prompt, its echo, and that it was accepted.
    fn line(q: &mut Quote, text: &str) {
        q.printed(EDIT);
        for key in text.as_bytes() {
            q.typed(&[*key]);
            q.printed(&[*key]);
        }
        q.typed(b"\r");
        q.printed(RUN);
    }

    #[test]
    fn output_is_quoted_and_the_typed_line_and_prompt_are_not() {
        let mut q = Quote::default();
        line(&mut q, "login --key typed-secret");
        q.printed("\x1b[32m완료 1\x1b[0m   \r\nstep 2\r\n".as_bytes());
        q.printed(EDIT);
        assert_eq!(q.find("완료 1\nstep 2").as_deref(), Some("완료 1\nstep 2"));
        assert_eq!(q.find("ep 2\n").as_deref(), Some("ep 2"));
        for no in ["typed-secret", "$ ", "$ \nstep", "never printed", "  \n"] {
            assert!(q.find(no).is_none(), "{no}");
        }
    }

    #[test]
    fn a_shell_without_marks_has_nothing_to_quote() {
        let mut q = Quote::default();
        q.printed(b"PS> ");
        q.typed(b"dir\r");
        q.printed(b"dir\r\nfile.txt\r\nPS> ");
        assert!(q.find("file.txt").is_none());
    }

    #[test]
    fn keys_typed_into_a_running_command_are_never_output() {
        let mut q = Quote::default();
        line(&mut q, "run");
        q.printed(b"Password: ");
        q.typed(b"hunter2\r");
        q.printed(b"hunter2\r\nwelcome\r\n");
        assert_eq!(q.find("Password:").as_deref(), Some("Password:"));
        assert!(q.find("hunter2").is_none() && q.find("welcome").is_none());
        // Typed ahead: the shell shows it again at the next prompt and runs it.
        q.printed(b"\x1b[?2004h$ hunter2\r\n\x1b[?2004l\rlate\r\n");
        assert!(q.find("hunter2").is_none() && q.find("late").is_none());
        // Once the prompt was silent for a while nothing is left of it.
        q.printed(EDIT);
        q.typed_at(b"l", Instant::now() + QUIET);
        q.typed(b"\r");
        q.printed(RUN);
        q.printed(b"fresh\r\n");
        assert!(q.find("fresh").is_some());
    }

    #[test]
    fn a_key_right_after_enter_holds_back_the_next_output() {
        let mut q = Quote::default();
        q.printed(EDIT);
        q.typed(b"a\r");
        q.typed(b"token\r");
        q.printed(b"a\r\n\x1b[?2004l\rtoken\r\nout\r\n");
        assert!(q.find("token").is_none() && q.find("out").is_none());
        let mut q = Quote::default();
        q.printed(EDIT);
        q.typed(b"one\rtwo\r");
        q.printed(RUN);
        q.printed(b"two\r\n");
        assert!(q.find("two").is_none());
    }

    #[test]
    fn a_screen_that_is_drawn_again_ends_the_output() {
        for redraw in ["\x1b[H", "\x1b[2J", "\x1b[?1049h", "\x1b[3;1H", "\x1b[A", "\x1b[2K", "\x1bM"] {
            let mut q = Quote::default();
            line(&mut q, "x");
            q.printed(b"before\r\n");
            q.printed(redraw.as_bytes());
            q.printed(b"$ x-typed\r\n");
            assert!(q.find("before").is_some() && q.find("x-typed").is_none(), "{redraw:?}");
        }
        let mut q = Quote::default();
        line(&mut q, "x");
        q.printed(b"before\r\n");
        q.resized();
        q.printed(b"$ x-typed\r\n");
        assert!(q.find("before").is_some() && q.find("x-typed").is_none());
    }

    #[test]
    fn marks_in_pieces_and_printed_over_lines_are_understood() {
        let mut q = Quote::default();
        for b in b"\x1b]133;A\x07$ \x1b]133;B\x1b\\" {
            q.printed(&[*b]);
        }
        q.typed(b"make\r");
        for b in "make\r\n\x1b]133;C\x07 10%\r100%\r\na\x08b\x1b[3Cc 한\r\n\x1b]133;D;0\x07after".as_bytes() {
            q.printed(&[*b]);
        }
        assert_eq!(q.find("100%\nb   c 한").as_deref(), Some("100%\nb   c 한"));
        assert!(q.find(" 10%").is_none() && q.find("after").is_none());
    }

    #[test]
    fn zsh_hooks_and_prompt_after_the_output_are_not_part_of_it() {
        let start = b"\r\x1b[0m\x1b[27m\x1b[24m\x1b[Jme@mac app % \x1b[K\x1b[?2004h";
        let blanks = " ".repeat(79);
        let clear = format!("\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m{blanks}\r \r");
        // Keys that were there before the first prompt, echoed twice.
        let mut q = Quote::default();
        q.typed(b"early\r");
        q.printed(b"early\r\n");
        q.printed(clear.as_bytes());
        q.printed(start);
        q.printed(b"early\x1b[?2004l\r\r\nran\r\n");
        assert!(q.find("ran").is_none() && q.find("early").is_none());
        let mut q = Quote::default();
        q.printed(start);
        q.typed(b"make\r");
        q.printed(b"make\x1b[?2004l\r\r\nbuilt\r\n");
        q.printed(clear.as_bytes());
        q.printed(b"from precmd\r\n");
        q.printed(start);
        assert!(q.find("built").is_some());
        for no in ["%", "from precmd", "me@mac", "make"] {
            assert!(q.find(no).is_none(), "{no}");
        }
        // Erasing a progress line is not the end of a command.
        let mut q = Quote::default();
        line(&mut q, "x");
        q.printed(b"50%\r          \rdone\r\nnext\r\n");
        assert!(q.find("done\nnext").is_some());
    }

    #[test]
    fn a_prompt_that_was_replaced_takes_the_output_before_it_away() {
        let mut q = Quote::default();
        let run = |q: &mut Quote, before: &[u8]| {
            q.printed(before);
            q.printed(b"\x1b]133;B\x07");
            q.typed(b"dir\r");
            q.printed(b"dir\r\n\x1b]133;C\x07file.txt\r\n");
        };
        run(&mut q, b"\x1b]133;A\x07PS app> ");
        assert!(q.find("file.txt").is_some());
        run(&mut q, b"\x1b]133;A\x07PS app> ");
        assert_eq!(q.spans.len(), 2);
        // No start of the prompt any more.
        run(&mut q, b"custom> ");
        assert!(q.find("custom>").is_none());
        assert_eq!(q.spans.len(), 2);
    }

    #[test]
    fn what_is_kept_has_a_limit() {
        let mut q = Quote::default();
        line(&mut q, "x");
        for n in 0..40_000 {
            q.printed(format!("line {n:08}\r\n").as_bytes());
        }
        assert!(q.spans.iter().map(Vec::len).sum::<usize>() <= CAP);
        assert!(q.find("line 00000001").is_none() && q.find("line 00039999").is_some());
    }
}
