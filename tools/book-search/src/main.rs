// Offline search for the opening books in src/book.js.
//
//   cargo run --release -- "<passes>" <goal> <out.tree>
//
// <passes> is a list like "1;2;3;4;6,6:2,40:4": each pass tries that many best cells per
// position; "size:width" pairs narrow the beam for positions with at most `size` layouts.
// Every pass starts from the values the previous one found. <goal> is -1 for the fewest
// openings on average, or the number of misses allowed for "no more than 10 openings" (6).
// Then: node scripts/pack-book.js mean.tree ten.tree
//
// The commands behind the current books (about 12 minutes each on 16 threads):
//   cargo run --release -- "1;2;3;4;6,6:2,40:4;10,6:2,30:4,200:6" -1 mean.tree
//   cargo run --release -- "1;2;3;4;6,6:2,40:4;8,6:2,30:4,200:6" 6 ten.tree
//
// It is a beam search: good books, with no proof that they are the best possible. Threads
// share a memo, so two runs may differ in the third decimal of the average.
use rayon::prelude::*;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::Mutex;
use std::time::Instant;

const R: usize = 5;
const C: usize = 6;
const N: usize = 30;
const K: usize = 4;
#[derive(Default)]
struct Id(u64);
impl Hasher for Id {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, _: &[u8]) {
        unreachable!()
    }
    fn write_u64(&mut self, x: u64) {
        self.0 = x
    }
}
type Map = HashMap<u64, (u32, u8), BuildHasherDefault<Id>>;
const SH: usize = 4096;

#[derive(Clone, Copy)]
struct Lay {
    l: u32,
    g: u32,
    z: [u64; 4],
}
struct Ctx {
    pass: u8,
    rmin: usize,
    rtop: usize,
    memo2: Vec<Mutex<Map>>,
    memo: Vec<Mutex<Map>>,
    beam: Vec<(usize, usize)>,
    full: u32,
    big: u64,
    par: usize,
    pw: f64,
    estt: Vec<Vec<f64>>,
    acc: Vec<Vec<(std::sync::atomic::AtomicU64, std::sync::atomic::AtomicU64)>>,
}

fn sm(x: &mut u64) -> u64 {
    *x = x.wrapping_add(0x9E3779B97F4A7C15);
    let mut z = *x;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
    z ^ (z >> 31)
}

fn layouts() -> Vec<Lay> {
    let mut nb = [0u32; N];
    for i in 0..N {
        let (r, c) = (i / C, i % C);
        if r > 0 {
            nb[i] |= 1 << (i - C)
        }
        if r < R - 1 {
            nb[i] |= 1 << (i + C)
        }
        if c > 0 {
            nb[i] |= 1 << (i - 1)
        }
        if c < C - 1 {
            nb[i] |= 1 << (i + 1)
        }
    }
    let mut v = vec![];
    for a in 0..N {
        for b in a + 1..N {
            for c in b + 1..N {
                for d in c + 1..N {
                    v.push((
                        1u32 << a | 1 << b | 1 << c | 1 << d,
                        nb[a] | nb[b] | nb[c] | nb[d],
                    ))
                }
            }
        }
    }
    let mut z: HashMap<u32, u64> = HashMap::new();
    let mut s = 12345u64;
    for x in &v {
        z.insert(x.0, sm(&mut s));
    }
    let sym = |m: u32, k: usize| {
        let mut o = 0u32;
        for i in 0..N {
            if m >> i & 1 == 1 {
                let (mut r, mut c) = (i / C, i % C);
                if k & 1 == 1 {
                    r = R - 1 - r
                }
                if k & 2 == 2 {
                    c = C - 1 - c
                }
                o |= 1 << (r * C + c)
            }
        }
        o
    };
    v.iter()
        .map(|&(l, g)| Lay {
            l,
            g,
            z: [z[&sym(l, 0)], z[&sym(l, 1)], z[&sym(l, 2)], z[&sym(l, 3)]],
        })
        .collect()
}
fn key(s: &[Lay], extra: u64) -> u64 {
    let mut h = [0u64; 4];
    for x in s {
        for k in 0..4 {
            h[k] = h[k].wrapping_add(x.z[k])
        }
    }
    let m = h.iter().min().unwrap();
    m ^ extra.wrapping_mul(0xD6E8FEB86659FD93)
}
fn split(s: &[Lay], c: usize) -> [Vec<Lay>; 4] {
    let mut o = [vec![], vec![], vec![], vec![]];
    for x in s {
        o[((x.l >> c & 1) << 1 | (x.g >> c & 1)) as usize].push(*x)
    }
    o
}

impl Ctx {
    fn lb(&self, n: usize, found: usize) -> u64 {
        // information bound: leaves with m misses <= C(k-1+m,m)*2^(k+m-1)
        let k = K - found;
        if k == 0 || n <= 1 {
            return 0;
        }
        let mut left = n as u64;
        let mut m = 0u64;
        let mut t = 0u64;
        let mut comb = 1u64;
        loop {
            let cap = comb << (k as u64 + m - 1);
            let x = left.min(cap);
            t += x * m;
            left -= x;
            if left == 0 {
                return t;
            }
            m += 1;
            comb = comb * (k as u64 - 1 + m) / m;
        }
    }
    // best known value of a state (goal aware): memo if present, otherwise the heuristic playout
    fn known(&self, s: &[Lay], opened: u32, found: usize, b: i32) -> f64 {
        let n = s.len();
        if n <= 1 || found >= K {
            return 0.0;
        }
        let mut and = !0u32;
        let mut ga = !0u32;
        let mut go = 0u32;
        for x in s {
            and &= x.l;
            ga &= x.g;
            go |= x.g
        }
        let cert = and & !opened;
        if cert != 0 {
            let c = cert.trailing_zeros() as usize;
            let o2 = opened | 1 << c;
            if (ga >> c & 1) == (go >> c & 1) {
                return self.known(s, o2, found + 1, b);
            }
            let o = split(s, c);
            return self.known(&o[2], o2, found + 1, b) + self.known(&o[3], o2, found + 1, b);
        }
        let ky = key(s, (b + 2) as u64);
        if let Some(&(v, _)) = self.memo[(ky >> 52) as usize % SH].lock().unwrap().get(&ky) {
            return self.unpack(v) as f64;
        }
        if b < 0 {
            self.hv(s, opened, found) as f64
        } else {
            let (f, m) = self.hb(s, opened, found, b);
            f as f64 * self.big as f64 + m as f64
        }
    }
    fn hb(&self, s: &[Lay], opened: u32, found: usize, b: i32) -> (u32, u32) {
        // heuristic playout with the limit
        let n = s.len();
        if n <= 1 || found >= K {
            return (0, 0);
        }
        if b < 0 {
            return (0, self.hv(s, opened, found));
        }
        let (mut a, mut g, mut bo) = ([0u32; 32], [0u32; 32], [0u32; 32]);
        for x in s {
            let mut m = x.l & !opened;
            while m != 0 {
                let c = m.trailing_zeros() as usize;
                a[c] += 1;
                bo[c] += x.g >> c & 1;
                m &= m - 1
            }
            m = x.g & !opened;
            while m != 0 {
                g[m.trailing_zeros() as usize] += 1;
                m &= m - 1
            }
        }
        let nn = n as u32;
        let mut bc = 0;
        let mut bv = f64::MAX;
        for c in 0..N {
            if opened >> c & 1 == 1 || (a[c] == 0 && (g[c] == 0 || g[c] == nn)) {
                continue;
            }
            if a[c] == nn {
                bc = c;
                break;
            }
            let v = self.pri(nn, a[c], g[c], bo[c]);
            if v < bv {
                bv = v;
                bc = c
            }
        }
        let o = split(s, bc);
        let miss = nn - a[bc];
        let mut r = (if b == 0 { miss } else { 0 }, miss);
        for k in 0..4 {
            if !o[k].is_empty() {
                let q = self.hb(
                    &o[k],
                    opened | 1 << bc,
                    found + k / 2,
                    if k >= 2 { b } else { b - 1 },
                );
                r.0 += q.0;
                r.1 += q.1
            }
        }
        r
    }
    fn hv(&self, s: &[Lay], opened: u32, found: usize) -> u32 {
        let n = s.len();
        if n <= 1 || found >= K {
            return 0;
        }
        let (mut a, mut g, mut bo) = ([0u32; 32], [0u32; 32], [0u32; 32]);
        let ky = key(s, (opened & s[0].l) as u64 ^ 0x5bd1e995u64 << 20 ^ 77);
        let _ = ky;
        let sh = &self.memo2[(ky >> 52) as usize % SH];
        if n > 3 {
            if let Some(&(v, _)) = sh.lock().unwrap().get(&ky) {
                return v;
            }
        }
        for x in s {
            let mut m = x.l & !opened;
            while m != 0 {
                let c = m.trailing_zeros() as usize;
                a[c] += 1;
                bo[c] += x.g >> c & 1;
                m &= m - 1
            }
            m = x.g & !opened;
            while m != 0 {
                g[m.trailing_zeros() as usize] += 1;
                m &= m - 1
            }
        }
        let nn = n as u32;
        let mut bc = 0;
        let mut bv = f64::MAX;
        for c in 0..N {
            if opened >> c & 1 == 1 || (a[c] == 0 && (g[c] == 0 || g[c] == nn)) {
                continue;
            }
            if a[c] == nn {
                bc = c;
                break;
            }
            let v = self.pri(nn, a[c], g[c], bo[c]);
            if v < bv {
                bv = v;
                bc = c
            }
        }
        let o = split(s, bc);
        let mut t = nn - a[bc];
        for k in 0..4 {
            if !o[k].is_empty() {
                t += self.hv(&o[k], opened | 1 << bc, found + k / 2)
            }
        }
        if n > 3 {
            sh.lock().unwrap().insert(ky, (t, 0));
        }
        t
    }
    #[inline]
    fn pri(&self, nn: u32, a: u32, g: u32, bo: u32) -> f64 {
        let (n11, n10, n01) = (bo, a - bo, g - bo);
        let n00 = nn - n11 - n10 - n01;
        let nf = nn as f64;
        let p = a as f64 / nf;
        let ss = ((n00 as f64).powi(2)
            + (n01 as f64).powi(2)
            + (n10 as f64).powi(2)
            + (n11 as f64).powi(2))
            / nf
            / nf;
        (1.0 - p)
            * if self.pw == 2.0 {
                ss * ss
            } else {
                ss * ss * ss
            }
    }
    // b>=0: misses still allowed before the goal-2 limit is broken; b<0: pure mean. value=big*fails+misses; >=alpha => MAX
    fn go(
        &self,
        s: &[Lay],
        opened: u32,
        found: usize,
        b: i32,
        alpha: u64,
        fresh: bool,
    ) -> (u64, u8) {
        let n = s.len();
        if n == 1 {
            let m = s[0].l & !opened;
            return (
                0,
                if m == 0 {
                    255
                } else {
                    m.trailing_zeros() as u8
                },
            );
        }
        let (mut a, mut g, mut bo) = ([0u32; 32], [0u32; 32], [0u32; 32]);
        for x in s {
            let mut m = x.l & !opened;
            let both = x.l & x.g & !opened;
            while m != 0 {
                a[m.trailing_zeros() as usize] += 1;
                m &= m - 1
            }
            m = both;
            while m != 0 {
                bo[m.trailing_zeros() as usize] += 1;
                m &= m - 1
            }
            m = x.g & !opened;
            while m != 0 {
                g[m.trailing_zeros() as usize] += 1;
                m &= m - 1
            }
        }
        for c in 0..N {
            if opened >> c & 1 == 0 && a[c] as usize == n {
                let o2 = opened | 1 << c;
                if g[c] == 0 || g[c] as usize == n {
                    return (self.go(s, o2, found + 1, b, alpha, false).0, c as u8);
                }
                let o = split(s, c);
                let mut t = 0;
                for k in 2..4 {
                    if !o[k].is_empty() {
                        let v = self
                            .go(&o[k], o2, found + 1, b, alpha - t.min(alpha), false)
                            .0;
                        if v == u64::MAX {
                            return (v, c as u8);
                        }
                        t += v
                    }
                }
                return (t, c as u8);
            }
        }
        let ky = key(s, (b + 2) as u64);
        let shard = &self.memo[(ky >> 52) as usize % SH];
        let old = shard.lock().unwrap().get(&ky).copied();
        if let Some((v, p)) = old {
            if !fresh && p == self.pass {
                return (self.unpack(v), 0);
            }
        }
        let amax = *a.iter().max().unwrap() as u64;
        let nn = n as u32;
        if (n as u64 - amax).max(self.lb(n, found)) >= alpha {
            return (u64::MAX, 255);
        }
        let mut cand: Vec<(f64, u8, u32)> = Vec::with_capacity(30);
        let kk = found;
        for c in 0..N {
            if opened >> c & 1 == 1 {
                continue;
            }
            let (n11, n10, n01) = (bo[c], a[c] - bo[c], g[c] - bo[c]);
            let n00 = nn - n11 - n10 - n01;
            if a[c] == 0 && (g[c] == 0 || g[c] == nn) {
                continue;
            }
            let nf = n as f64;
            let p = a[c] as f64 / nf;
            let ss = ((n00 as f64).powi(2)
                + (n01 as f64).powi(2)
                + (n10 as f64).powi(2)
                + (n11 as f64).powi(2))
                / nf
                / nf;
            let _ = kk;
            cand.push(((1.0 - p) * ss.powf(self.pw), c as u8, a[c]));
        }
        cand.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
        let w = self
            .beam
            .iter()
            .find(|x| n <= x.0)
            .map(|x| x.1)
            .unwrap_or(self.full as usize);
        if n >= self.rmin && cand.len() > 1 {
            cand.truncate(self.rtop);
            let f = |x: &(f64, u8, u32)| {
                let o = split(s, x.1 as usize);
                let o2 = opened | 1u32 << x.1;
                let t = nn - x.2;
                let mut t = t as f64;
                let b2 = if b >= 0 && b - 1 < 0 {
                    -1
                } else if b >= 0 {
                    b - 1
                } else {
                    -1
                };
                if b == 0 {
                    t += self.big as f64 * (nn - x.2) as f64
                }
                for k in 0..4 {
                    if !o[k].is_empty() {
                        t += self.known(&o[k], o2, found + k / 2, if k >= 2 { b } else { b2 })
                    }
                }
                (t, x.1, x.2)
            };
            cand = if n > self.par {
                cand.par_iter().map(f).collect()
            } else {
                cand.iter().map(f).collect()
            };
            cand.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
        }
        cand.truncate(w);
        let one = |c: u8, ac: u32, best: u64| -> u64 {
            let o = split(s, c as usize);
            let o2 = opened | 1u32 << c;
            let miss = (nn - ac) as u64;
            let mut t = miss;
            let mut b2 = b;
            if b >= 0 {
                b2 = b - 1;
                if b2 < 0 {
                    t += self.big * miss;
                }
            }
            let l = [
                self.lb(o[0].len(), found),
                self.lb(o[1].len(), found),
                self.lb(o[2].len(), found + 1),
                self.lb(o[3].len(), found + 1),
            ];
            let mut rest: u64 = l.iter().sum();
            if t + rest >= best {
                return u64::MAX;
            }
            for k in [0usize, 1, 2, 3] {
                if o[k].is_empty() {
                    continue;
                }
                rest -= l[k];
                let v = self
                    .go(
                        &o[k],
                        o2,
                        found + k / 2,
                        if k >= 2 { b } else { b2.max(-1) },
                        if best == u64::MAX {
                            best
                        } else {
                            best - t - rest
                        },
                        false,
                    )
                    .0;
                if v == u64::MAX || t + v + rest >= best {
                    return u64::MAX;
                }
                t += v;
            }
            t
        };
        let mut best = (alpha, 255u8);
        if n > self.par {
            // best-first then the rest in parallel with a shared bound
            let v = one(cand[0].1, cand[0].2, u64::MAX);
            best = (v, cand[0].1);
            let bd = std::sync::atomic::AtomicU64::new(v);
            let r: Vec<_> = cand[1..]
                .par_iter()
                .map(|x| {
                    let v = one(x.1, x.2, bd.load(std::sync::atomic::Ordering::Relaxed));
                    bd.fetch_min(v, std::sync::atomic::Ordering::Relaxed);
                    (v, x.1)
                })
                .collect();
            for (v, c) in r {
                if v < best.0 {
                    best = (v, c)
                }
            }
        } else {
            for x in &cand {
                let v = one(x.1, x.2, best.0);
                if v < best.0 {
                    best = (v, x.1)
                }
            }
        }
        if best.1 == 255 {
            return (u64::MAX, 255);
        }
        if b < 0 {
            let i = ((n as f64).log2() * 2.0) as usize;
            let e = &self.acc[found][i];
            e.0.fetch_add(best.0, std::sync::atomic::Ordering::Relaxed);
            e.1.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
        }
        let mut v = best.0;
        if let Some((ov, _)) = old {
            v = v.min(self.unpack(ov));
        }
        if !fresh {
            shard.lock().unwrap().insert(ky, (self.pack(v), self.pass));
        }
        if fresh {
            best
        } else {
            (v, best.1)
        }
    }
    fn estk(&self, n: usize, found: usize) -> f64 {
        if n <= 1 || found >= K {
            return 0.0;
        }
        let x = ((n as f64).log2() * 2.0 - 0.5).max(0.0);
        let i = x as usize;
        let f = x - i as f64;
        let t = &self.estt[found];
        (t[i] * (1.0 - f) + t[i + 1] * f).max(0.0)
    }
    fn pack(&self, v: u64) -> u32 {
        let f = v / self.big;
        let m = v % self.big;
        assert!(f < (1 << 15) && m < (1 << 18) || f == 0 && m < u32::MAX as u64);
        ((f as u32) << 18) | m as u32
    }
    fn unpack(&self, v: u32) -> u64 {
        (v >> 18) as u64 * self.big + (v & ((1 << 18) - 1)) as u64
    }
}
fn walk(
    x: &Ctx,
    s: &[Lay],
    opened: u32,
    found: usize,
    b: i32,
    d: usize,
    h: &mut [u64],
    tree: &mut Vec<u8>,
) {
    if found == K {
        h[d] += s.len() as u64;
        return;
    }
    let n = s.len();
    let mut best = (f64::MAX, 0usize);
    let un = !opened & ((1 << N) - 1);
    if n == 1 {
        best.1 = (s[0].l & un).trailing_zeros() as usize
    } else {
        let and = s.iter().fold(un, |q, y| q & y.l);
        if and != 0 {
            best.1 = and.trailing_zeros() as usize
        } else {
            for c in 0..N {
                if un >> c & 1 == 0 {
                    continue;
                }
                let o = split(s, c);
                if o.iter().any(|q| q.len() == n) {
                    continue;
                }
                let o2 = opened | 1 << c;
                let miss = o[0].len() + o[1].len();
                let mut t = miss as f64;
                if b == 0 {
                    t += x.big as f64 * miss as f64
                }
                for k in 0..4 {
                    if !o[k].is_empty() {
                        t += x.known(
                            &o[k],
                            o2,
                            found + k / 2,
                            if k >= 2 { b } else { (b - 1).max(-1) },
                        )
                    }
                }
                if t < best.0 {
                    best = (t, c)
                }
            }
        }
    }
    let c = best.1;
    tree.push(c as u8);
    let o = split(s, c);
    for k in 0..4 {
        if !o[k].is_empty() {
            walk(
                x,
                &o[k],
                opened | 1 << c,
                found + k / 2,
                if k >= 2 { b } else { (b - 1).max(-1) },
                d + 1,
                h,
                tree,
            )
        }
    }
}
fn main() {
    let a: Vec<String> = std::env::args().collect(); // full beam-spec goal
    let specs: Vec<(u32, Vec<(usize, usize)>)> = a[1]
        .split(';')
        .map(|q| {
            let mut it = q.split(',');
            let f = it.next().unwrap().parse().unwrap();
            (
                f,
                it.map(|p| {
                    let q: Vec<usize> = p.split(':').map(|x| x.parse().unwrap()).collect();
                    (q[0], q[1])
                })
                .collect(),
            )
        })
        .collect();
    let (full, beam) = specs[0].clone();
    let goal: i32 = a.get(2).map(|x| x.parse().unwrap()).unwrap_or(-1);
    rayon::ThreadPoolBuilder::new()
        .num_threads(16)
        .stack_size(64 << 20)
        .build_global()
        .unwrap();
    let all = layouts();
    let mut estt = vec![vec![0f64; 40]; K + 1];
    for k in 0..K {
        for i in 0..40 {
            estt[k][i] = 0.5 * i as f64 / 2.0
        }
    }
    if let Ok(t) = std::fs::read_to_string("est.txt") {
        let v: Vec<f64> = t.split_whitespace().map(|x| x.parse().unwrap()).collect();
        for k in 0..K {
            for i in 0..40 {
                estt[k][i] = v[k * 40 + i]
            }
        }
    }
    let acc = (0..K)
        .map(|_| {
            (0..40)
                .map(|_| (Default::default(), Default::default()))
                .collect()
        })
        .collect();
    let ev = |k: &str, d: usize| std::env::var(k).map(|x| x.parse().unwrap()).unwrap_or(d);
    let mut x = Ctx {
        pass: 0,
        rmin: ev("RMIN", 8),
        rtop: ev("RTOP", 16),
        memo2: (0..SH).map(|_| Mutex::new(Map::default())).collect(),
        memo: (0..SH).map(|_| Mutex::new(Map::default())).collect(),
        beam,
        full,
        big: 1 << 30,
        par: 400,
        pw: std::env::var("PW")
            .map(|x| x.parse().unwrap())
            .unwrap_or(3.0),
        estt,
        acc,
    };
    for (pi, (f, bm)) in specs.iter().enumerate() {
        x.pass = pi as u8;
        x.full = *f;
        x.beam = bm.clone();
        let t = Instant::now();
        let mut h = vec![0u64; 31];
        let v = x.go(&all, 0, 0, goal, u64::MAX, false);
        let el = t.elapsed();
        let mut tree = vec![];
        walk(&x, &all, 0, 0, goal, 0, &mut h, &mut tree);
        let tot: u64 = h.iter().enumerate().map(|(d, n)| d as u64 * n).sum();
        let le: u64 = h[..=10].iter().sum();
        let worst = h.iter().rposition(|n| *n > 0).unwrap();
        let states: usize = x.memo.iter().map(|m| m.lock().unwrap().len()).sum();
        println!("pass {} {:?} goal {}: value {} mean {:.5} first {} le10 {} = {:.3}% worst {} states {} time {:.1}s", f,bm,goal,v.0%x.big,tot as f64/27405.0,tree[0],le,100.0*le as f64/27405.0,worst,states,el.as_secs_f64());
        if let Some(p) = a.get(3) {
            std::fs::write(p, &tree).unwrap();
        }
    }
}
