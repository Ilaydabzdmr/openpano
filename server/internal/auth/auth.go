package auth

import (
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

// CookieName is the browser session cookie.
const CookieName = "pano_session"

// CSRFHeader carries the session's CSRF token on state-changing requests.
const CSRFHeader = "X-CSRF-Token"

// Config is everything panod passes in.
type Config struct {
	Dir              string // data directory; the state lives in Dir/.auth
	OpenRegistration bool   // anyone may register (the first account always may)
	TrustProxy       bool   // believe X-Forwarded-For and X-Forwarded-Proto
	Origins          []string
	NoCreate         bool // replica: boards never get an owner by being opened
	SessionTTL       time.Duration
	Limits           Limits
	Now              func() time.Time
	Log              *slog.Logger
}

// Auth ties the store, the access rules and the rate limits together.
type Auth struct {
	Store  *Store
	Access *Access
	cfg    Config
	now    func() time.Time
	log    *slog.Logger

	opsLim, blobLim, knockLim Pair
	logins                    *loginGuard
}

// New opens (or starts) the auth state under cfg.Dir/.auth.
func New(cfg Config) (*Auth, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.SessionTTL == 0 {
		cfg.SessionTTL = 30 * 24 * time.Hour
	}
	if cfg.Log == nil {
		cfg.Log = slog.Default()
	}
	st, err := OpenStore(path.Join(cfg.Dir, ".auth"), cfg.Now)
	if err != nil {
		return nil, err
	}
	acc := newAccess(st, cfg.Dir, cfg.Now)
	acc.NoCreate = cfg.NoCreate
	l := cfg.Limits
	pair := func(perSec, burst float64) Pair {
		return Pair{User: NewLimiter(perSec, burst, cfg.Now), IP: NewLimiter(perSec*2, burst*2, cfg.Now)}
	}
	return &Auth{Store: st, Access: acc, cfg: cfg, now: cfg.Now, log: cfg.Log,
		opsLim:   pair(l.OpsPerSec, l.OpsPerSec*2),
		blobLim:  pair(l.BlobsPerMin/60, l.BlobsPerMin),
		knockLim: pair(l.KnocksPerMin/60, l.KnocksPerMin),
		logins:   newLoginGuard(l, cfg.Now)}, nil
}

// RegistrationOpen says whether a visitor may create an account now.
func (a *Auth) RegistrationOpen() bool { return a.cfg.OpenRegistration || a.Store.UserCount() == 0 }

// ---- who is calling ----

// Identity is an authenticated caller.
type Identity struct {
	User    *User
	Session *Session // nil when a token was used
}

// Identify reads a bearer token or the session cookie of an HTTP request.
// It returns nil for an anonymous or unknown caller.
func (a *Auth) Identify(r *http.Request) *Identity {
	if h := r.Header.Get("Authorization"); h != "" {
		if tok, ok := strings.CutPrefix(h, "Bearer "); ok {
			if u := a.Store.TokenUser(strings.TrimSpace(tok)); u != nil {
				return &Identity{User: u}
			}
		}
		return nil // a wrong token is never rescued by a cookie
	}
	if c, err := r.Cookie(CookieName); err == nil {
		if u, se := a.Store.SessionUser(c.Value); u != nil {
			return &Identity{User: u, Session: se}
		}
	}
	return nil
}

// Bearer resolves an "authorization" header value (gRPC metadata).
func (a *Auth) Bearer(h string) *User {
	tok, ok := strings.CutPrefix(h, "Bearer ")
	if !ok {
		return nil
	}
	return a.Store.TokenUser(strings.TrimSpace(tok))
}

// ClientIP is the caller's address (the left-most X-Forwarded-For entry only when TrustProxy is set).
func (a *Auth) ClientIP(r *http.Request) string {
	if a.cfg.TrustProxy {
		if f := r.Header.Get("X-Forwarded-For"); f != "" {
			ip, _, _ := strings.Cut(f, ",")
			return strings.TrimSpace(ip)
		}
	}
	return HostOnly(r.RemoteAddr)
}

// HostOnly strips the port of a host:port address.
func HostOnly(addr string) string {
	if h, _, err := net.SplitHostPort(addr); err == nil {
		return h
	}
	return addr
}

func (a *Auth) secure(r *http.Request) bool {
	return r.TLS != nil || (a.cfg.TrustProxy && r.Header.Get("X-Forwarded-Proto") == "https")
}

// OriginOK is the check browsers' Origin headers pass: same host, or a configured pattern.
func (a *Auth) OriginOK(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true // not a browser cross-site request
	}
	u, err := url.Parse(o)
	if err != nil || u.Host == "" {
		return false
	}
	if u.Host == r.Host {
		return true
	}
	for _, p := range a.cfg.Origins {
		if ok, _ := path.Match(strings.TrimSpace(p), u.Host); ok {
			return true
		}
	}
	return false
}

// CSRFOK checks the double submit token of a cookie-authenticated, state-changing
// request. Token callers (no cookie) are exempt: a browser never attaches them by itself.
func (a *Auth) CSRFOK(r *http.Request, id *Identity) bool {
	if id == nil || id.Session == nil {
		return true
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	got := r.Header.Get(CSRFHeader)
	return got != "" && subtle.ConstantTimeCompare([]byte(got), []byte(id.Session.CSRF)) == 1
}

// ---- rate limits ----

// AllowOps takes n operations from the user's and the address's budget.
func (a *Auth) AllowOps(u *User, ip string, n int) (bool, time.Duration) {
	return a.opsLim.Allow(u.ID, ip, float64(n))
}

// AllowKnock takes one knock from the user's and the address's budget.
func (a *Auth) AllowKnock(u *User, ip string) (bool, time.Duration) {
	return a.knockLim.Allow(u.ID, ip, 1)
}

// AllowUpload takes one upload from the user's and the address's budget.
func (a *Auth) AllowUpload(u *User, ip string) (bool, time.Duration) {
	return a.blobLim.Allow(u.ID, ip, 1)
}

// ---- blob gate ----

func jsonError(w http.ResponseWriter, code int, msg string, retry time.Duration) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if retry > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
	}
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// BlobGate is the check /api/blobs runs before it touches anything. It writes
// the refusal itself and returns false, or returns true.
func (a *Auth) BlobGate(w http.ResponseWriter, r *http.Request, board string, upload bool) bool {
	id := a.Identify(r)
	if id == nil {
		jsonError(w, http.StatusUnauthorized, "login required", 0)
		return false
	}
	if upload && !a.CSRFOK(r, id) {
		jsonError(w, http.StatusForbidden, "bad or missing CSRF token", 0)
		return false
	}
	if !a.Access.Resolve(board, id.User, false).CanEnter() {
		jsonError(w, http.StatusForbidden, "no access to this board", 0)
		return false
	}
	if upload {
		if ok, wait := a.AllowUpload(id.User, a.ClientIP(r)); !ok {
			jsonError(w, http.StatusTooManyRequests, "too many uploads, slow down", wait)
			return false
		}
	}
	return true
}
