package auth

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

type userJSON struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Admin    bool   `json:"admin"`
}

func toJSON(u *User) *userJSON { return &userJSON{u.ID, u.Username, u.Admin} }

// Routes registers the account and access endpoints on mux:
//
//	GET    /api/auth/me                   who am I, CSRF token, whether registration is open
//	POST   /api/auth/register             {username, password}
//	POST   /api/auth/login                {username, password}
//	POST   /api/auth/logout
//	POST   /api/auth/token                {username, password, name} -> {token}   (for the CLI and gRPC)
//	GET    /api/auth/tokens               list my tokens
//	DELETE /api/auth/tokens/{id}
//	GET    /api/admin/users               (admin)
//	POST   /api/admin/users               (admin) {username, password, admin}
//	GET    /api/boards/{id}/members       (owner or admin) {owner, members}
//	PUT    /api/boards/{id}/members       (owner or admin) {members, owner?}
func (a *Auth) Routes(mux *http.ServeMux) {
	h := func(f http.HandlerFunc) http.Handler { return a.api(f) }
	mux.Handle("GET /api/auth/me", h(a.me))
	mux.Handle("POST /api/auth/register", h(a.register))
	mux.Handle("POST /api/auth/login", h(a.login))
	mux.Handle("POST /api/auth/logout", h(a.logout))
	mux.Handle("POST /api/auth/token", h(a.tokenFromPassword))
	mux.Handle("GET /api/auth/tokens", h(a.listTokens))
	mux.Handle("DELETE /api/auth/tokens/{id}", h(a.deleteToken))
	mux.Handle("GET /api/admin/users", h(a.listUsers))
	mux.Handle("POST /api/admin/users", h(a.createUser))
	mux.Handle("GET /api/boards/{id}/members", h(a.getMembers))
	mux.Handle("PUT /api/boards/{id}/members", h(a.putMembers))
	// preflight for all of them
	mux.Handle("OPTIONS /api/auth/", h(func(http.ResponseWriter, *http.Request) {}))
	mux.Handle("OPTIONS /api/admin/", h(func(http.ResponseWriter, *http.Request) {}))
	mux.Handle("OPTIONS /api/boards/{id}/members", h(func(http.ResponseWriter, *http.Request) {}))
}

// api wraps an endpoint: origin check, CORS for the allowed origins (with
// credentials, the page may live on another port in development), no caching.
func (a *Auth) api(f http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.OriginOK(r) {
			jsonError(w, http.StatusForbidden, "origin not allowed", 0)
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			hd := w.Header()
			hd.Set("Access-Control-Allow-Origin", o)
			hd.Set("Access-Control-Allow-Credentials", "true")
			hd.Set("Vary", "Origin")
			hd.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			hd.Set("Access-Control-Allow-Headers", "Content-Type, "+CSRFHeader)
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		f(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(io.LimitReader(r.Body, 16<<10))
	if err := dec.Decode(v); err != nil {
		jsonError(w, http.StatusBadRequest, "bad JSON body", 0)
		return false
	}
	return true
}

// need returns the caller, or writes 401 (and 403 for a missing CSRF token on writes).
func (a *Auth) need(w http.ResponseWriter, r *http.Request) *Identity {
	id := a.Identify(r)
	if id == nil {
		jsonError(w, http.StatusUnauthorized, "login required", 0)
		return nil
	}
	if !a.CSRFOK(r, id) {
		jsonError(w, http.StatusForbidden, "bad or missing CSRF token", 0)
		return nil
	}
	return id
}

func (a *Auth) setCookie(w http.ResponseWriter, r *http.Request, value string, ttl time.Duration) {
	c := &http.Cookie{Name: CookieName, Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: a.secure(r)}
	if ttl > 0 {
		c.MaxAge = int(ttl.Seconds())
	} else {
		c.MaxAge = -1
	}
	http.SetCookie(w, c)
}

type meReply struct {
	User             *userJSON `json:"user"`
	CSRF             string    `json:"csrf"`
	OpenRegistration bool      `json:"openRegistration"`
	Setup            bool      `json:"setup"` // no account exists yet: the next one becomes the administrator
}

func (a *Auth) me(w http.ResponseWriter, r *http.Request) {
	out := meReply{OpenRegistration: a.RegistrationOpen(), Setup: a.Store.UserCount() == 0}
	if id := a.Identify(r); id != nil {
		out.User = toJSON(id.User)
		if id.Session != nil {
			out.CSRF = id.Session.CSRF
		}
	}
	writeJSON(w, http.StatusOK, out)
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Name     string `json:"name"`
	Admin    bool   `json:"admin"`
}

// guard runs the login rate limit. It writes the refusal and returns false when blocked.
func (a *Auth) guard(w http.ResponseWriter, r *http.Request, user string) bool {
	if ok, wait := a.logins.check(a.ClientIP(r), user); !ok {
		jsonError(w, http.StatusTooManyRequests, "too many attempts, wait a moment", wait)
		return false
	}
	return true
}

func (a *Auth) startSession(w http.ResponseWriter, r *http.Request, u *User) {
	cookie, se, err := a.Store.NewSession(u.ID, a.cfg.SessionTTL)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "cannot start session", 0)
		return
	}
	a.setCookie(w, r, cookie, a.cfg.SessionTTL)
	writeJSON(w, http.StatusOK, meReply{User: toJSON(u), CSRF: se.CSRF, OpenRegistration: a.RegistrationOpen()})
}

func (a *Auth) register(w http.ResponseWriter, r *http.Request) {
	var c credentials
	if !readJSON(w, r, &c) || !a.guard(w, r, c.Username) {
		return
	}
	if !a.RegistrationOpen() {
		jsonError(w, http.StatusForbidden, ErrRegistrationClosed.Error(), 0)
		return
	}
	u, err := a.Store.CreateUser(c.Username, c.Password, false, !a.cfg.OpenRegistration)
	if err != nil {
		code := http.StatusBadRequest
		switch {
		case errors.Is(err, ErrExists):
			code = http.StatusConflict
		case errors.Is(err, ErrRegistrationClosed):
			code = http.StatusForbidden
		}
		jsonError(w, code, err.Error(), 0)
		return
	}
	a.startSession(w, r, u)
}

func (a *Auth) login(w http.ResponseWriter, r *http.Request) {
	var c credentials
	if !readJSON(w, r, &c) || !a.guard(w, r, c.Username) {
		return
	}
	ip := a.ClientIP(r)
	u, err := a.Store.Verify(c.Username, c.Password)
	if err != nil {
		a.logins.failed(ip, c.Username)
		jsonError(w, http.StatusUnauthorized, err.Error(), 0)
		return
	}
	a.logins.ok(ip, c.Username)
	a.startSession(w, r, u)
}

func (a *Auth) logout(w http.ResponseWriter, r *http.Request) {
	id := a.need(w, r)
	if id == nil {
		return
	}
	if c, err := r.Cookie(CookieName); err == nil {
		a.Store.DeleteSession(c.Value)
	}
	a.setCookie(w, r, "", 0)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *Auth) tokenFromPassword(w http.ResponseWriter, r *http.Request) {
	var c credentials
	if !readJSON(w, r, &c) || !a.guard(w, r, c.Username) {
		return
	}
	ip := a.ClientIP(r)
	u, err := a.Store.Verify(c.Username, c.Password)
	if err != nil {
		a.logins.failed(ip, c.Username)
		jsonError(w, http.StatusUnauthorized, err.Error(), 0)
		return
	}
	a.logins.ok(ip, c.Username)
	name := strings.TrimSpace(c.Name)
	if name == "" {
		name = "cli"
	}
	if len(name) > 60 {
		name = name[:60]
	}
	plain, t, err := a.Store.NewToken(u.ID, name)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "cannot make token", 0)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": plain, "id": t.ID, "user": toJSON(u)})
}

func (a *Auth) listTokens(w http.ResponseWriter, r *http.Request) {
	id := a.need(w, r)
	if id == nil {
		return
	}
	type row struct {
		ID      string    `json:"id"`
		Name    string    `json:"name"`
		Created time.Time `json:"created"`
	}
	out := []row{}
	for _, t := range a.Store.Tokens(id.User.ID) {
		out = append(out, row{t.ID, t.Name, t.Created})
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *Auth) deleteToken(w http.ResponseWriter, r *http.Request) {
	id := a.need(w, r)
	if id == nil {
		return
	}
	if !a.Store.DeleteToken(id.User.ID, r.PathValue("id")) {
		jsonError(w, http.StatusNotFound, "no such token", 0)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *Auth) admin(w http.ResponseWriter, r *http.Request) *Identity {
	id := a.need(w, r)
	if id == nil {
		return nil
	}
	if !id.User.Admin {
		jsonError(w, http.StatusForbidden, "administrators only", 0)
		return nil
	}
	return id
}

func (a *Auth) listUsers(w http.ResponseWriter, r *http.Request) {
	if a.admin(w, r) == nil {
		return
	}
	out := []*userJSON{}
	for _, u := range a.Store.Users() {
		out = append(out, toJSON(u))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *Auth) createUser(w http.ResponseWriter, r *http.Request) {
	if a.admin(w, r) == nil {
		return
	}
	var c credentials
	if !readJSON(w, r, &c) {
		return
	}
	u, err := a.Store.CreateUser(c.Username, c.Password, c.Admin, false)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, ErrExists) {
			code = http.StatusConflict
		}
		jsonError(w, code, err.Error(), 0)
		return
	}
	writeJSON(w, http.StatusCreated, toJSON(u))
}

type membersBody struct {
	Owner   string   `json:"owner"`
	Members []string `json:"members"`
}

func (a *Auth) getMembers(w http.ResponseWriter, r *http.Request) {
	id := a.need(w, r)
	if id == nil {
		return
	}
	owner, members, err := a.Access.Members(r.PathValue("id"), id.User)
	if err != nil {
		jsonError(w, http.StatusForbidden, err.Error(), 0)
		return
	}
	writeJSON(w, http.StatusOK, membersBody{Owner: owner, Members: members})
}

func (a *Auth) putMembers(w http.ResponseWriter, r *http.Request) {
	id := a.need(w, r)
	if id == nil {
		return
	}
	var b membersBody
	if !readJSON(w, r, &b) {
		return
	}
	board := r.PathValue("id")
	if err := a.Access.SetMembers(board, id.User, b.Members, b.Owner); err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, ErrNotManager) {
			code = http.StatusForbidden
		}
		jsonError(w, code, err.Error(), 0)
		return
	}
	owner, members, _ := a.Access.Members(board, id.User)
	writeJSON(w, http.StatusOK, membersBody{Owner: owner, Members: members})
}
