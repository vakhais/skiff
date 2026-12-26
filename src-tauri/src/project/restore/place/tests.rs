use super::super::super::workspace::tests::lab;
use super::*;

/// Takes the hunks `pick` of a to b out of c.
fn undo(a: &str, b: &str, c: &str, pick: &[usize]) -> (Vec<Fate>, Option<String>) {
    let l = lab(false);
    let desk = Desk::new(&l.db).unwrap();
    let found = desk.compare(&[(Some(a.as_bytes()), Some(b.as_bytes()))], SHOWN).unwrap().remove(0);
    let blocks: Vec<Block> = found.hunks.iter().enumerate().map(|(i, h)| Block { id: i.to_string(), parts: h.parts.clone() }).collect();
    let (from, to) = (b.as_bytes().to_vec(), c.as_bytes().to_vec());
    let diffs = differ(&desk, &[(&from, &to)]).unwrap();
    let (fates, text) = carry(&desk, a.as_bytes(), b.as_bytes(), c.as_bytes(), &diffs[0], &pick.iter().map(|i| &blocks[*i]).collect::<Vec<_>>()).unwrap();
    (fates, text.map(|t| String::from_utf8(t).unwrap()))
}
fn lines(n: usize) -> Vec<String> {
    (1..=n).map(|i| format!("line {i}\n")).collect()
}
fn with(lines: &[String], changes: &[(usize, &str)]) -> String {
    let mut lines = lines.to_vec();
    for (n, text) in changes { lines[n - 1] = text.to_string(); }
    lines.concat()
}

#[test]
fn one_block_goes_and_everything_else_stays() {
    let base = lines(40);
    let (a, b) = (base.concat(), with(&base, &[(5, "agent 5\n"), (30, "agent 30\n")]));
    let ready = vec![Fate::Ready];
    // Nothing happened since.
    assert_eq!(undo(&a, &b, &b, &[0]), (ready.clone(), Some(with(&base, &[(30, "agent 30\n")]))));
    assert_eq!(undo(&a, &b, &b, &[0, 1]), (vec![Fate::Ready; 2], Some(a.clone())));
    // Somebody went on in the same file.
    let c = with(&base, &[(5, "agent 5\n"), (15, "user\nuser too\n"), (30, "agent 30\n"), (40, "")]);
    assert_eq!(undo(&a, &b, &c, &[1]), (ready.clone(), Some(with(&base, &[(5, "agent 5\n"), (15, "user\nuser too\n"), (40, "")]))));
    // Four unchanged lines in between are enough, none are not.
    let c = with(&base, &[(5, "agent 5\n"), (25, "user\n"), (30, "agent 30\n")]);
    assert_eq!(undo(&a, &b, &c, &[1]).0, ready);
    for n in [29, 31] {
        let c = with(&base, &[(5, "agent 5\n"), (n, "user\n"), (30, "agent 30\n")]);
        assert_eq!(undo(&a, &b, &c, &[1]), (vec![Fate::Not("overlap")], None), "{n}");
        // The other block does not suffer from it.
        assert_eq!(undo(&a, &b, &c, &[0]).0, ready);
    }
    let c = with(&base, &[(5, "agent 5\n"), (30, "agent 30, then the user\n")]);
    assert_eq!(undo(&a, &b, &c, &[1]), (vec![Fate::Not("overlap")], None));
    // One that cannot go keeps the text of the file as it is.
    assert_eq!(undo(&a, &b, &c, &[0, 1]), (vec![Fate::Ready, Fate::Not("overlap")], None));
}

#[test]
fn line_ends_marks_and_the_last_line_survive() {
    let a = "\u{feff}한글 첫 줄\r\n둘\r\n셋\r\n넷\r\n다섯\r\n여섯\r\n일곱\r\n여덟\r\n아홉\n끝";
    let b = "\u{feff}한글 첫 줄\r\n둘 고침\r\n셋\r\n넷\r\n다섯\r\n여섯\r\n일곱\r\n여덟\r\n아홉\n끝 고침";
    assert_eq!(undo(a, b, b, &[0, 1]).1.unwrap(), a);
    // Back again: the change of a restore is taken back like any other.
    assert_eq!(undo(b, a, a, &[0, 1]).1.unwrap(), b);
    let c = b.replace("다섯\r\n", "다섯\r\n사용자\r\n");
    assert_eq!(undo(a, b, &c, &[0, 1]).1.unwrap(), a.replace("다섯\r\n", "다섯\r\n사용자\r\n"));
    // Only the ends of the lines are other ones now: that is a change of all of them.
    assert_eq!(undo(a, b, &b.replace("\r\n", "\n"), &[0]), (vec![Fate::Not("overlap")], None));
}

#[test]
fn repeated_text_is_held_only_where_it_leaves_two_places() {
    let part = "start\nvalue = 1\nend\n\n";
    let a = part.repeat(3);
    let b = format!("{part}{}{part}", part.replace('1', "2"));
    assert_eq!(undo(&a, &b, &b, &[0]).1.unwrap(), a);
    // The same section once more above it: nobody can tell where it came in.
    assert_eq!(undo(&a, &b, &format!("{part}{b}"), &[0]), (vec![Fate::Not("ambiguous")], None));
    // Where the sections have a name of their own the same edit is no question.
    let named = |v: [u8; 3]| v.iter().enumerate().map(|(i, v)| format!("[{i}]\nstart\nvalue = {v}\nend\n\n")).collect::<String>();
    assert_eq!(undo(&named([1, 1, 1]), &named([1, 2, 1]), &format!("[new]\n{part}{}", named([1, 2, 1])), &[0]).1.unwrap(), format!("[new]\n{part}{}", named([1, 1, 1])));
    // Two that read alike, and one of them was made by the run.
    let twice = part.replace('1', "2");
    let (b, c) = (format!("{part}{twice}{part}"), format!("{part}{twice}{twice}{part}"));
    assert_eq!(undo(&a, &b, &c, &[0]), (vec![Fate::Not("ambiguous")], None));
    // A line was added in the middle of equal ones: which of them is it?
    let (a, b) = ("x\nx\nx\nx\nx\nx\nx\nx\n".to_owned(), "x\nx\nx\nx\nx\nx\nx\nx\nx\n".to_owned());
    assert_eq!(undo(&a, &b, &format!("{b}x\n"), &[0]).0, [Fate::Not("ambiguous")]);
}

#[test]
fn a_copy_of_the_place_elsewhere_does_not_hold_what_has_only_one_way_to_fit() {
    // The same braces and blank lines all over the file, as in real sources.
    let body = |n: usize, v: &str| format!("fn f{n}() {{\n    let x = {v};\n    if x {{\n        go();\n    }}\n}}\n\n");
    let all = |v: &dyn Fn(usize) -> String| (0..30).map(|n| body(n, &v(n))).collect::<String>();
    let (a, b) = (all(&|_| "1".into()), all(&|n| if n == 10 { "2".into() } else { "1".into() }));
    let c = b.replace("fn f3() {\n", "fn f3() {\n    // user\n").replace("fn f20() {\n", "// user\nfn f20() {\n");
    let expect = a.replace("fn f3() {\n", "fn f3() {\n    // user\n").replace("fn f20() {\n", "// user\nfn f20() {\n");
    assert_eq!(undo(&a, &b, &c, &[0]).1.unwrap(), expect);
}

#[test]
fn what_somebody_took_back_is_not_taken_back_twice() {
    let base = lines(30);
    let (a, b) = (base.concat(), with(&base, &[(5, "agent 5\n"), (20, "agent 20\n")]));
    let c = with(&base, &[(5, "agent 5\n"), (12, "user\n")]);
    assert_eq!(undo(&a, &b, &c, &[1]), (vec![Fate::Already], Some(c.clone())));
    assert_eq!(undo(&a, &b, &c, &[0, 1]), (vec![Fate::Ready, Fate::Already], Some(with(&base, &[(12, "user\n")]))));
    // An added line among equal ones that is gone again, whichever Git names.
    let (a, b) = ("a\n}\n}\nb\n", "a\n}\n}\n}\nb\n");
    assert_eq!(undo(a, b, a, &[0]), (vec![Fate::Already], Some(a.into())));
    // Taken back and changed next to it: that is neither.
    let c = with(&base, &[(5, "agent 5\n"), (21, "user\n")]);
    assert_eq!(undo(&base.concat(), &with(&base, &[(5, "agent 5\n"), (20, "agent 20\n")]), &c, &[1]).0, [Fate::Not("overlap")]);
}

#[test]
fn the_longest_common_part_is_counted_right() {
    // Against the plain table, on small texts of few different lines.
    let mut seed = 7u32;
    let mut next = |n: u32| { seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345); (seed >> 16) % n };
    for round in 0..300 {
        let mut text = |most: u32| (0..next(most)).map(|_| next(4)).collect::<Vec<u32>>();
        let (a, b) = (text(150), text(150));
        let mut table = vec![vec![0usize; b.len() + 1]; a.len() + 1];
        for i in 0..a.len() { for j in 0..b.len() {
            table[i + 1][j + 1] = if a[i] == b[j] { table[i][j] + 1 } else { table[i][j + 1].max(table[i + 1][j]) };
        } }
        assert_eq!(common(&a, &b, &mut WORK.clone()), Some(table[a.len()][b.len()]), "{round}");
    }
    let (a, b): (Vec<u32>, Vec<u32>) = ((0..20_000).collect(), (0..20_000).rev().collect());
    assert_eq!(common(&a, &b, &mut 1000), None);
}
