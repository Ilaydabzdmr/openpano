package auth

import (
	"strings"
	"sync"
	"time"
)

// Limiter is a set of token buckets, one per key (a user id or an address).
// A nil *Limiter allows everything, so "0 = off" needs no special case.
type Limiter struct {
	rate  float64 // tokens per second
	burst float64
	now   func() time.Time

	mu    sync.Mutex
	m     map[string]*bucket
	sweep time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

// NewLimiter makes a limiter refilling rate tokens per second up to burst.
// rate <= 0 returns nil (no limit).
func NewLimiter(rate, burst float64, now func() time.Time) *Limiter {
	if rate <= 0 {
		return nil
	}
	if burst < 1 {
		burst = 1
	}
	if now == nil {
		now = time.Now
	}
	return &Limiter{rate: rate, burst: burst, now: now, m: map[string]*bucket{}}
}

// Allow takes n tokens from key's bucket. When it refuses, retry says how long
// until n tokens exist (nothing was taken).
func (l *Limiter) Allow(key string, n float64) (ok bool, retry time.Duration) {
	if l == nil {
		return true, 0
	}
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.sweep) > time.Minute { // forget keys that sat idle long enough to be full again
		for k, b := range l.m {
			if now.Sub(b.last) > time.Duration(l.burst/l.rate*float64(time.Second))+time.Minute {
				delete(l.m, k)
			}
		}
		l.sweep = now
	}
	b := l.m[key]
	if b == nil {
		b = &bucket{tokens: l.burst, last: now}
		l.m[key] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if n > l.burst {
		n = l.burst // one request bigger than the whole bucket still passes when the bucket is full
	}
	if b.tokens >= n {
		b.tokens -= n
		return true, 0
	}
	return false, time.Duration((n - b.tokens) / l.rate * float64(time.Second))
}

// Pair limits by user and by address: both must have room.
type Pair struct{ User, IP *Limiter }

// Allow takes n from both buckets.
func (p Pair) Allow(user, ip string, n float64) (bool, time.Duration) {
	if ok, wait := p.User.Allow(user, n); !ok {
		return false, wait
	}
	return p.IP.Allow(ip, n)
}

// Limits are the configurable rates. Zero turns a limit off.
type Limits struct {
	OpsPerSec    float64 // per user; an address gets twice as much
	BlobsPerMin  float64 // uploads, per user; an address gets twice as much
	KnocksPerMin float64 // per user; an address gets twice as much
	LoginsPerMin float64 // login and register attempts per address
	BackoffAfter int     // consecutive failures for one (address, username) before delays start
	BackoffMax   time.Duration
	BackoffUnit  time.Duration
}

// DefaultLimits are used when nothing is configured.
func DefaultLimits() Limits {
	return Limits{OpsPerSec: 200, BlobsPerMin: 60, KnocksPerMin: 6, LoginsPerMin: 20, BackoffAfter: 5, BackoffMax: 15 * time.Minute, BackoffUnit: 2 * time.Second}
}

// loginGuard slows down password guessing: a token bucket per address, and
// after BackoffAfter failures for the same (address, username) every further
// failure doubles the wait before that pair may try again.
type loginGuard struct {
	l    Limits
	ip   *Limiter
	now  func() time.Time
	mu   sync.Mutex
	fail map[string]*failRec
}

type failRec struct {
	n     int
	until time.Time
	last  time.Time
}

func newLoginGuard(l Limits, now func() time.Time) *loginGuard {
	return &loginGuard{l: l, ip: NewLimiter(l.LoginsPerMin/60, l.LoginsPerMin, now), now: now, fail: map[string]*failRec{}}
}

func failKey(ip, user string) string { return ip + "|" + strings.ToLower(user) }

// check says whether this attempt may run now.
func (g *loginGuard) check(ip, user string) (bool, time.Duration) {
	if ok, wait := g.ip.Allow(ip, 1); !ok {
		return false, wait
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	for k, f := range g.fail { // old records go away
		if now.Sub(f.last) > time.Hour && now.After(f.until) {
			delete(g.fail, k)
		}
	}
	if f := g.fail[failKey(ip, user)]; f != nil && now.Before(f.until) {
		return false, f.until.Sub(now)
	}
	return true, 0
}

func (g *loginGuard) failed(ip, user string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	k := failKey(ip, user)
	f := g.fail[k]
	if f == nil {
		f = &failRec{}
		g.fail[k] = f
	}
	now := g.now()
	f.n++
	f.last = now
	if g.l.BackoffAfter > 0 && f.n >= g.l.BackoffAfter {
		d := g.l.BackoffUnit << min(f.n-g.l.BackoffAfter, 20)
		if d <= 0 || d > g.l.BackoffMax {
			d = g.l.BackoffMax
		}
		f.until = now.Add(d)
	}
}

func (g *loginGuard) ok(ip, user string) {
	g.mu.Lock()
	delete(g.fail, failKey(ip, user))
	g.mu.Unlock()
}
