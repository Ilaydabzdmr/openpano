package auth

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func init() { Params = Argon2Params{Time: 1, MemoryK: 64, Threads: 1} } // fast hashes in tests

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func newAuth(t *testing.T, mod func(*Config)) (*Auth, *clock, string) {
	t.Helper()
	dir := t.TempDir()
	clk := &clock{t: time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)}
	cfg := Config{Dir: dir, Now: clk.Now, Limits: DefaultLimits(), Origins: []string{"localhost:*"}}
	if mod != nil {
		mod(&cfg)
	}
	a, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return a, clk, dir
}

func mkUser(t *testing.T, a *Auth, name string, admin bool) *User {
	t.Helper()
	u, err := a.Store.CreateUser(name, "password-"+name, admin, false)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func TestPasswordHash(t *testing.T) {
	h, err := HashPassword("correct horse")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(h, "$argon2id$v=19$") || strings.Contains(h, "correct") {
		t.Fatalf("odd hash %q", h)
	}
	if !CheckPassword(h, "correct horse") || CheckPassword(h, "correct horsE") || CheckPassword(h, "") {
		t.Fatal("verification wrong")
	}
	h2, _ := HashPassword("correct horse")
	if h == h2 {
		t.Fatal("same salt twice")
	}
	for _, bad := range []string{"", "plain", "$argon2id$v=19$m=1,t=1,p=1$x", "$argon2id$v=19$m=99999999,t=1,p=1$AAAA$AAAA", "$bcrypt$v=19$m=1,t=1,p=1$AAAA$AAAA"} {
		if CheckPassword(bad, "x") {
			t.Fatalf("malformed hash %q accepted", bad)
		}
	}
	if ValidUsername("a") == nil || ValidUsername("bad name") == nil || ValidUsername("Ayla_1") != nil {
		t.Fatal("username rules")
	}
	if ValidPassword("short") == nil || ValidPassword("long enough") != nil {
		t.Fatal("password rules")
	}
}

func TestFirstUserIsAdminAndPersists(t *testing.T) {
	a, clk, dir := newAuth(t, nil)
	first := mkUser(t, a, "Ayla", false)
	second := mkUser(t, a, "Berk", false)
	if !first.Admin || second.Admin {
		t.Fatalf("first admin=%v second admin=%v", first.Admin, second.Admin)
	}
	if _, err := a.Store.CreateUser("ayla", "password-x", false, false); err != ErrExists {
		t.Fatalf("names are unique ignoring case: %v", err)
	}
	if _, err := a.Store.Verify("AYLA", "password-Ayla"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.Verify("Ayla", "nope nope nope"); err != ErrBadLogin {
		t.Fatal("wrong password accepted")
	}
	if _, err := a.Store.Verify("ghost", "password-ghost"); err != ErrBadLogin {
		t.Fatal("unknown user accepted")
	}
	cookie, _, _ := a.Store.NewSession(second.ID, time.Hour)
	tok, _, _ := a.Store.NewToken(second.ID, "cli")

	b, err := New(Config{Dir: dir, Now: clk.Now, Limits: DefaultLimits()}) // restart
	if err != nil {
		t.Fatal(err)
	}
	if u, _ := b.Store.SessionUser(cookie); u == nil || u.Username != "Berk" {
		t.Fatal("session lost over restart")
	}
	if u := b.Store.TokenUser(tok); u == nil || u.Username != "Berk" {
		t.Fatal("token lost over restart")
	}
	raw, _ := os.ReadFile(filepath.Join(dir, ".auth", "state.json"))
	if strings.Contains(string(raw), tok) || strings.Contains(string(raw), cookie) || strings.Contains(string(raw), "password-Ayla") {
		t.Fatal("secrets stored in plain text")
	}
	clk.Add(2 * time.Hour)
	if u, _ := b.Store.SessionUser(cookie); u != nil {
		t.Fatal("expired session still valid")
	}
}

func TestIdentify(t *testing.T) {
	a, _, _ := newAuth(t, nil)
	u := mkUser(t, a, "Ayla", false)
	cookie, se, _ := a.Store.NewSession(u.ID, time.Hour)
	tok, _, _ := a.Store.NewToken(u.ID, "cli")

	req := func(mod func(*http.Request)) *Identity {
		r := httptest.NewRequest("GET", "/x", nil)
		mod(r)
		return a.Identify(r)
	}
	if id := req(func(r *http.Request) { r.AddCookie(&http.Cookie{Name: CookieName, Value: cookie}) }); id == nil || id.Session == nil || id.Session.CSRF != se.CSRF {
		t.Fatal("cookie not recognised")
	}
	if id := req(func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+tok) }); id == nil || id.Session != nil || id.User.ID != u.ID {
		t.Fatal("token not recognised")
	}
	if req(func(r *http.Request) { r.Header.Set("Authorization", "Bearer pano_wrong") }) != nil {
		t.Fatal("wrong token accepted")
	}
	if req(func(r *http.Request) {
		r.Header.Set("Authorization", "Bearer pano_wrong")
		r.AddCookie(&http.Cookie{Name: CookieName, Value: cookie})
	}) != nil {
		t.Fatal("a cookie rescued a wrong token")
	}
	if req(func(r *http.Request) { r.AddCookie(&http.Cookie{Name: CookieName, Value: "junk"}) }) != nil || req(func(*http.Request) {}) != nil {
		t.Fatal("anonymous accepted")
	}
	if a.Bearer("Bearer "+tok) == nil || a.Bearer(tok) != nil {
		t.Fatal("grpc bearer parsing")
	}
}

func TestBoardOwnership(t *testing.T) {
	a, _, dir := newAuth(t, nil)
	admin := mkUser(t, a, "Root", true)
	ayla := mkUser(t, a, "Ayla", false)
	berk := mkUser(t, a, "Berk", false)

	if a.Access.Resolve("new1", ayla, false) != RoleNone {
		t.Fatal("a board that does not exist must not be given away without create")
	}
	if a.Access.Resolve("new1", ayla, true) != RoleOwner {
		t.Fatal("creator is not owner")
	}
	if a.Access.Resolve("new1", berk, true) != RoleNone {
		t.Fatal("second visitor became owner")
	}
	if a.Access.Resolve("new1", admin, false) != RoleAdmin {
		t.Fatal("admin does not enter directly")
	}
	if a.Access.OwnerName("new1") != "Ayla" {
		t.Fatal("owner name")
	}
	// a board from before accounts: no owner, only admins enter, everyone else knocks
	_ = os.MkdirAll(filepath.Join(dir, "legacy"), 0o755)
	if a.Access.Resolve("legacy", ayla, true) != RoleNone || a.Access.Resolve("legacy", admin, true) != RoleAdmin {
		t.Fatal("legacy board rule")
	}
	if a.Access.OwnerName("legacy") != "" {
		t.Fatal("legacy board has an owner")
	}
	// bad ids never resolve
	if a.Access.Resolve("../etc", admin, true) != RoleNone {
		t.Fatal("bad id")
	}
	// members enter directly
	if err := a.Access.SetMembers("new1", berk, []string{"Berk"}, ""); err != ErrNotManager {
		t.Fatalf("non-owner edited members: %v", err)
	}
	if err := a.Access.SetMembers("new1", ayla, []string{"berk"}, ""); err != nil {
		t.Fatal(err)
	}
	if a.Access.Resolve("new1", berk, false) != RoleMember {
		t.Fatal("member must enter")
	}
	if err := a.Access.SetMembers("new1", ayla, []string{"ghost"}, ""); err == nil {
		t.Fatal("unknown member accepted")
	}
	// admin can hand a legacy board over
	if err := a.Access.SetMembers("legacy", admin, nil, "Ayla"); err != nil {
		t.Fatal(err)
	}
	if a.Access.Resolve("legacy", ayla, false) != RoleOwner {
		t.Fatal("handover")
	}
	// a replica never gives ownership
	r, _, _ := newAuth(t, func(c *Config) { c.NoCreate = true })
	ru := mkUser(t, r, "Root", true)
	rb := mkUser(t, r, "Berk", false)
	if r.Access.Resolve("fresh", rb, true) != RoleNone || r.Access.Resolve("fresh", ru, true) != RoleAdmin {
		t.Fatal("replica ownership")
	}
}

func TestKnockAdmitDenyAndGrantLife(t *testing.T) {
	a, clk, _ := newAuth(t, nil)
	mkUser(t, a, "Root", true)
	ayla := mkUser(t, a, "Ayla", false)
	berk := mkUser(t, a, "Berk", false)
	cem := mkUser(t, a, "Cem", false)
	a.Access.Resolve("room", ayla, true)

	// the owner's inbox is live
	list, stop := a.Access.Watch("room")
	defer stop()
	if got := <-list; len(got) != 0 {
		t.Fatal("inbox not empty")
	}
	w := a.Access.Knock("room", berk)
	if got := <-list; len(got) != 1 || got[0].Name != "Berk" || got[0].User != berk.ID {
		t.Fatalf("inbox after knock: %+v", got)
	}
	// only managers decide
	if err := a.Access.Decide("room", cem, berk.ID, Admit); err != ErrNotManager {
		t.Fatalf("outsider decided: %v", err)
	}
	if a.Access.Resolve("room", berk, false) != RoleNone {
		t.Fatal("entered without grant")
	}
	if err := a.Access.Decide("room", ayla, berk.ID, Admit); err != nil {
		t.Fatal(err)
	}
	if d := <-w.C; d != Admit {
		t.Fatal("waiter not told")
	}
	if got := <-list; len(got) != 0 {
		t.Fatal("inbox not emptied")
	}
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("grant missing")
	}
	// reject
	w2 := a.Access.Knock("room", cem)
	_ = a.Access.Decide("room", ayla, cem.ID, Deny)
	if d := <-w2.C; d != Deny || a.Access.Resolve("room", cem, false) != RoleNone {
		t.Fatal("reject path")
	}

	// no connection: the grant survives a refresh, not a long absence
	clk.Add(50 * time.Second)
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("grant lost inside tolerance")
	}
	clk.Add(20 * time.Second) // 70 s since the grant, never connected
	if a.Access.Resolve("room", berk, false) != RoleNone {
		t.Fatal("grant outlived tolerance")
	}

	// connected: stays; leaving starts the minute
	w3 := a.Access.Knock("room", berk)
	_ = a.Access.Decide("room", ayla, berk.ID, Admit)
	<-w3.C
	detach := a.Access.Attach("room", berk.ID)
	clk.Add(30 * time.Minute)
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("connected guest dropped")
	}
	detach()
	detach() // twice is harmless
	clk.Add(40 * time.Second)
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("refresh tolerance missing")
	}
	re := a.Access.Attach("room", berk.ID) // the refreshed page reconnects
	clk.Add(10 * time.Minute)
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("reconnected guest dropped")
	}
	re()
	clk.Add(2 * time.Minute)
	if a.Access.Resolve("room", berk, false) != RoleNone {
		t.Fatal("grant outlived leaving")
	}

	// the eight hour cap holds even while connected
	w4 := a.Access.Knock("room", berk)
	_ = a.Access.Decide("room", ayla, berk.ID, Admit)
	<-w4.C
	a.Access.Attach("room", berk.ID)
	clk.Add(7 * time.Hour)
	if a.Access.Resolve("room", berk, false) != RoleGuest {
		t.Fatal("dropped before the cap")
	}
	clk.Add(2 * time.Hour)
	if a.Access.Resolve("room", berk, false) != RoleNone {
		t.Fatal("grant outlived 8 hours")
	}
}

func TestKnockCancelAndShared(t *testing.T) {
	a, _, _ := newAuth(t, nil)
	mkUser(t, a, "Root", true)
	ayla := mkUser(t, a, "Ayla", false)
	berk := mkUser(t, a, "Berk", false)
	a.Access.Resolve("room", ayla, true)
	w1 := a.Access.Knock("room", berk)
	w2 := a.Access.Knock("room", berk) // second tab of the same user
	if len(a.Access.Knocks("room")) != 1 {
		t.Fatal("one user, one knock")
	}
	w1.Cancel()
	if len(a.Access.Knocks("room")) != 1 {
		t.Fatal("knock vanished while a tab still waits")
	}
	_ = a.Access.Decide("room", ayla, berk.ID, Admit)
	if <-w2.C != Admit {
		t.Fatal("remaining tab not admitted")
	}
	w3 := a.Access.Knock("room", berk)
	w3.Cancel()
	if len(a.Access.Knocks("room")) != 0 {
		t.Fatal("cancelled knock stays")
	}
	if err := a.Access.Decide("room", ayla, berk.ID, Admit); err != nil {
		t.Fatal("answering a gone knock is not an error")
	}
}

func TestLimiter(t *testing.T) {
	clk := &clock{t: time.Unix(1000, 0)}
	l := NewLimiter(2, 4, clk.Now)
	for i := 0; i < 4; i++ {
		if ok, _ := l.Allow("u", 1); !ok {
			t.Fatalf("burst refused at %d", i)
		}
	}
	ok, wait := l.Allow("u", 1)
	if ok || wait < 400*time.Millisecond || wait > 600*time.Millisecond {
		t.Fatalf("expected ~500ms wait, ok=%v wait=%v", ok, wait)
	}
	if ok, _ := l.Allow("other", 1); !ok {
		t.Fatal("buckets are per key")
	}
	clk.Add(time.Second)
	if ok, _ := l.Allow("u", 2); !ok {
		t.Fatal("no refill")
	}
	if ok, _ := l.Allow("u", 1); ok {
		t.Fatal("refill too generous")
	}
	var off *Limiter
	if ok, _ := off.Allow("x", 1e9); !ok {
		t.Fatal("nil limiter must allow")
	}
	// a pair needs room in both
	p := Pair{User: NewLimiter(1, 1, clk.Now), IP: NewLimiter(1, 2, clk.Now)}
	if ok, _ := p.Allow("a", "ip", 1); !ok {
		t.Fatal("first")
	}
	if ok, _ := p.Allow("b", "ip", 1); !ok {
		t.Fatal("other user, same ip, ip still has room")
	}
	if ok, _ := p.Allow("c", "ip", 1); ok {
		t.Fatal("ip budget not enforced")
	}
}

func TestLoginBackoff(t *testing.T) {
	clk := &clock{t: time.Unix(1000, 0)}
	l := DefaultLimits()
	l.LoginsPerMin = 1000
	g := newLoginGuard(l, clk.Now)
	for i := 0; i < 4; i++ {
		if ok, _ := g.check("1.1.1.1", "ayla"); !ok {
			t.Fatal("blocked too early")
		}
		g.failed("1.1.1.1", "ayla")
	}
	g.failed("1.1.1.1", "ayla") // fifth failure
	ok, wait := g.check("1.1.1.1", "Ayla")
	if ok || wait != 2*time.Second {
		t.Fatalf("expected a 2s block, ok=%v wait=%v", ok, wait)
	}
	if ok, _ := g.check("2.2.2.2", "ayla"); !ok {
		t.Fatal("another address must not be locked out")
	}
	clk.Add(3 * time.Second)
	if ok, _ := g.check("1.1.1.1", "ayla"); !ok {
		t.Fatal("block does not end")
	}
	g.failed("1.1.1.1", "ayla")
	if _, wait := g.check("1.1.1.1", "ayla"); wait != 4*time.Second {
		t.Fatalf("backoff must double, got %v", wait)
	}
	g.ok("1.1.1.1", "ayla")
	if ok, _ := g.check("1.1.1.1", "ayla"); !ok {
		t.Fatal("success must reset")
	}
}

// ---- HTTP ----

type client struct {
	t   *testing.T
	a   *Auth
	h   http.Handler
	jar []*http.Cookie
	csr string
}

func newClient(t *testing.T, a *Auth) *client {
	mux := http.NewServeMux()
	a.Routes(mux)
	return &client{t: t, a: a, h: mux}
}

func (c *client) do(method, path string, body any, mod func(*http.Request)) *httptest.ResponseRecorder {
	var rd bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = *bytes.NewReader(b)
	}
	r := httptest.NewRequest(method, path, &rd)
	r.RemoteAddr = "9.9.9.9:1234"
	for _, ck := range c.jar {
		r.AddCookie(ck)
	}
	if mod != nil {
		mod(r)
	}
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	for _, ck := range w.Result().Cookies() {
		if ck.Name == CookieName {
			c.jar = nil
			if ck.MaxAge >= 0 {
				c.jar = []*http.Cookie{ck}
			}
		}
	}
	return w
}

func (c *client) csrf(r *http.Request) { r.Header.Set(CSRFHeader, c.csr) }

func (c *client) login(name, pw string) *httptest.ResponseRecorder {
	w := c.do("POST", "/api/auth/login", credentials{Username: name, Password: pw}, nil)
	var me meReply
	_ = json.Unmarshal(w.Body.Bytes(), &me)
	c.csr = me.CSRF
	return w
}

func TestHTTPRegistrationAndSession(t *testing.T) {
	a, _, _ := newAuth(t, nil)
	c := newClient(t, a)
	var me meReply
	_ = json.Unmarshal(c.do("GET", "/api/auth/me", nil, nil).Body.Bytes(), &me)
	if me.User != nil || !me.Setup || !me.OpenRegistration {
		t.Fatalf("fresh server: %+v", me)
	}
	w := c.do("POST", "/api/auth/register", credentials{Username: "Ayla", Password: "long-password"}, nil)
	if w.Code != 200 {
		t.Fatalf("first register: %d %s", w.Code, w.Body)
	}
	ck := w.Result().Cookies()[0]
	if !ck.HttpOnly || ck.SameSite != http.SameSiteLaxMode || ck.Secure {
		t.Fatalf("cookie flags: %+v", ck)
	}
	_ = json.Unmarshal(w.Body.Bytes(), &me)
	if me.User == nil || !me.User.Admin || me.CSRF == "" {
		t.Fatalf("first user must be admin: %+v", me)
	}
	c.csr = me.CSRF

	// registration is closed now; a second visitor is refused
	c2 := newClient(t, a)
	if w := c2.do("POST", "/api/auth/register", credentials{Username: "Berk", Password: "long-password"}, nil); w.Code != 403 {
		t.Fatalf("closed registration answered %d", w.Code)
	}
	// ... unless the admin makes the account
	if w := c.do("POST", "/api/admin/users", credentials{Username: "Berk", Password: "long-password"}, nil); w.Code != 403 {
		t.Fatalf("admin write without CSRF token: %d", w.Code)
	}
	if w := c.do("POST", "/api/admin/users", credentials{Username: "Berk", Password: "long-password"}, c.csrf); w.Code != 201 {
		t.Fatalf("admin create: %d %s", w.Code, w.Body)
	}
	if w := c2.login("Berk", "long-password"); w.Code != 200 {
		t.Fatal("created account cannot log in")
	}
	if w := c2.do("GET", "/api/admin/users", nil, nil); w.Code != 403 {
		t.Fatalf("non-admin listed users: %d", w.Code)
	}
	if w := c2.do("POST", "/api/admin/users", credentials{Username: "Cem", Password: "long-password"}, c2.csrf); w.Code != 403 {
		t.Fatalf("non-admin created a user: %d", w.Code)
	}
	// logout needs the CSRF token, then the cookie is dead
	if w := c.do("POST", "/api/auth/logout", nil, nil); w.Code != 403 {
		t.Fatalf("logout without token: %d", w.Code)
	}
	cookieBefore := c.jar
	if w := c.do("POST", "/api/auth/logout", nil, c.csrf); w.Code != 200 {
		t.Fatal("logout")
	}
	c.jar = cookieBefore
	if w := c.do("GET", "/api/auth/tokens", nil, nil); w.Code != 401 {
		t.Fatalf("old cookie still works: %d", w.Code)
	}
}

func TestHTTPOpenRegistrationAndOrigin(t *testing.T) {
	a, _, _ := newAuth(t, func(c *Config) { c.OpenRegistration = true })
	c := newClient(t, a)
	for _, n := range []string{"Ayla", "Berk"} {
		if w := newClient(t, a).do("POST", "/api/auth/register", credentials{Username: n, Password: "long-password"}, nil); w.Code != 200 {
			t.Fatalf("open registration refused %s: %d", n, w.Code)
		}
	}
	if a.Store.UserByName("Berk").Admin {
		t.Fatal("only the first account is admin")
	}
	evil := func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") }
	if w := c.do("POST", "/api/auth/login", credentials{Username: "Ayla", Password: "long-password"}, evil); w.Code != 403 {
		t.Fatalf("foreign origin login: %d", w.Code)
	}
	ok := func(r *http.Request) { r.Header.Set("Origin", "http://localhost:5173") }
	w := c.do("POST", "/api/auth/login", credentials{Username: "Ayla", Password: "long-password"}, ok)
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" || w.Header().Get("Access-Control-Allow-Credentials") != "true" {
		t.Fatalf("allowed origin: %d %v", w.Code, w.Header())
	}
	if w := c.do("POST", "/api/auth/register", credentials{Username: "Ayla", Password: "long-password"}, nil); w.Code != 409 {
		t.Fatalf("duplicate name: %d", w.Code)
	}
	if w := c.do("POST", "/api/auth/register", credentials{Username: "x", Password: "long-password"}, nil); w.Code != 400 {
		t.Fatalf("bad name: %d", w.Code)
	}
}

func TestHTTPLoginThrottleAndTokens(t *testing.T) {
	a, clk, _ := newAuth(t, nil)
	mkUser(t, a, "Ayla", true)
	c := newClient(t, a)
	for i := 0; i < 5; i++ {
		if w := c.login("Ayla", "wrong-password"); w.Code != 401 {
			t.Fatalf("wrong password: %d", w.Code)
		}
	}
	w := c.login("Ayla", "password-Ayla")
	if w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Fatalf("even the right password waits after repeated failures: %d", w.Code)
	}
	clk.Add(5 * time.Second)
	if w := c.login("Ayla", "password-Ayla"); w.Code != 200 {
		t.Fatalf("login after backoff: %d", w.Code)
	}

	// token from password (CLI), usable as Bearer; needs no CSRF token
	cli := newClient(t, a)
	w = cli.do("POST", "/api/auth/token", credentials{Username: "Ayla", Password: "password-Ayla", Name: "laptop"}, nil)
	var tr struct{ Token, ID string }
	_ = json.Unmarshal(w.Body.Bytes(), &tr)
	if w.Code != 200 || !strings.HasPrefix(tr.Token, "pano_") {
		t.Fatalf("token: %d %s", w.Code, w.Body)
	}
	bearer := func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+tr.Token) }
	if w := cli.do("GET", "/api/auth/tokens", nil, bearer); w.Code != 200 || !strings.Contains(w.Body.String(), "laptop") || strings.Contains(w.Body.String(), tr.Token) {
		t.Fatalf("token list: %d %s", w.Code, w.Body)
	}
	if w := cli.do("DELETE", "/api/auth/tokens/"+tr.ID, nil, bearer); w.Code != 200 {
		t.Fatalf("revoke: %d", w.Code)
	}
	if w := cli.do("GET", "/api/auth/tokens", nil, bearer); w.Code != 401 {
		t.Fatal("revoked token still works")
	}
}

func TestMembersEndpointAndBlobGate(t *testing.T) {
	a, _, _ := newAuth(t, nil)
	mkUser(t, a, "Root", true)
	ayla := mkUser(t, a, "Ayla", false)
	_ = mkUser(t, a, "Berk", false)
	a.Access.Resolve("room", ayla, true)
	ca, cb := newClient(t, a), newClient(t, a)
	ca.login("Ayla", "password-Ayla")
	cb.login("Berk", "password-Berk")

	if w := cb.do("GET", "/api/boards/room/members", nil, nil); w.Code != 403 {
		t.Fatalf("outsider read members: %d", w.Code)
	}
	if w := ca.do("PUT", "/api/boards/room/members", membersBody{Members: []string{"Berk"}}, ca.csrf); w.Code != 200 || !strings.Contains(w.Body.String(), "Berk") {
		t.Fatalf("owner set members: %d %s", w.Code, w.Body)
	}
	if w := ca.do("PUT", "/api/boards/../x/members", membersBody{}, ca.csrf); w.Code == 200 {
		t.Fatal("bad board id accepted")
	}

	gate := func(c *client, board string, upload bool, withCSRF bool) (bool, int) {
		r := httptest.NewRequest("GET", "/api/blobs", nil)
		if upload {
			r.Method = "POST"
		}
		r.RemoteAddr = "9.9.9.9:1"
		for _, ck := range c.jar {
			r.AddCookie(ck)
		}
		if withCSRF {
			r.Header.Set(CSRFHeader, c.csr)
		}
		w := httptest.NewRecorder()
		return a.BlobGate(w, r, board, upload), w.Code
	}
	if ok, code := gate(newClient(t, a), "room", false, false); ok || code != 401 {
		t.Fatalf("anonymous blob: %v %d", ok, code)
	}
	if ok, _ := gate(cb, "room", false, false); !ok {
		t.Fatal("member blocked")
	}
	if ok, code := gate(cb, "room", true, false); ok || code != 403 {
		t.Fatalf("upload without CSRF: %v %d", ok, code)
	}
	if ok, _ := gate(cb, "room", true, true); !ok {
		t.Fatal("upload with CSRF refused")
	}
	if ok, code := gate(cb, "other", false, false); ok || code != 403 {
		t.Fatalf("no access to a board nobody opened: %v %d", ok, code)
	}
	_ = a.Access.SetMembers("room", ayla, nil, "")
	if ok, _ := gate(cb, "room", false, false); ok {
		t.Fatal("removed member still enters")
	}
	// upload rate: 60 per minute per user by default
	_ = a.Access.SetMembers("room", ayla, []string{"Berk"}, "")
	passed := 0
	for i := 0; i < 100; i++ {
		if ok, code := gate(cb, "room", true, true); ok {
			passed++
		} else if code != 429 {
			t.Fatalf("expected 429, got %d", code)
		}
	}
	if passed < 55 || passed > 65 {
		t.Fatalf("upload budget: %d passed", passed)
	}
}

func TestOpsAndKnockLimits(t *testing.T) {
	a, _, _ := newAuth(t, func(c *Config) { c.Limits.OpsPerSec = 10; c.Limits.KnocksPerMin = 3 })
	u := mkUser(t, a, "Ayla", false)
	if ok, _ := a.AllowOps(u, "ip", 20); !ok {
		t.Fatal("burst is two seconds worth")
	}
	if ok, _ := a.AllowOps(u, "ip", 5); ok {
		t.Fatal("ops not limited")
	}
	n := 0
	for i := 0; i < 10; i++ {
		if ok, _ := a.AllowKnock(u, "ip"); ok {
			n++
		}
	}
	if n != 3 {
		t.Fatalf("knocks allowed: %d", n)
	}
	off, _, _ := newAuth(t, func(c *Config) { c.Limits = Limits{} })
	v := mkUser(t, off, "Berk", false)
	if ok, _ := off.AllowOps(v, "ip", 1e6); !ok {
		t.Fatal("zero must switch the limit off")
	}
}
