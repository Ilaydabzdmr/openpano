package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// User is a local account.
type User struct {
	ID       string    `json:"id"`
	Username string    `json:"username"`
	Hash     string    `json:"hash"`
	Admin    bool      `json:"admin,omitempty"`
	Created  time.Time `json:"created"`
}

// Token is a personal API token (gRPC, CLI). Only its SHA-256 is stored.
type Token struct {
	ID      string    `json:"id"`
	UserID  string    `json:"user"`
	Name    string    `json:"name"`
	Hash    string    `json:"hash"`
	Created time.Time `json:"created"`
}

// Session is a browser login. The cookie holds a random value; only its hash is stored.
type Session struct {
	Hash    string    `json:"hash"`
	UserID  string    `json:"user"`
	CSRF    string    `json:"csrf"`
	Expires time.Time `json:"expires"`
}

// BoardRec is the access record of a board: who owns it and who may enter directly.
type BoardRec struct {
	Owner   string   `json:"owner,omitempty"` // user id; empty: administrators manage it
	Members []string `json:"members,omitempty"`
}

type fileState struct {
	Users    []*User              `json:"users"`
	Tokens   []*Token             `json:"tokens"`
	Sessions []*Session           `json:"sessions"`
	Boards   map[string]*BoardRec `json:"boards"`
}

// Errors the HTTP layer maps to status codes.
var (
	ErrExists   = errors.New("username is taken")
	ErrBadLogin = errors.New("wrong username or password")
)

// Store keeps accounts, tokens, sessions and board records in one JSON file,
// rewritten atomically on every change. Grants and knocks are not in it (see Access).
type Store struct {
	path string
	now  func() time.Time

	mu       sync.Mutex
	users    map[string]*User // by id
	byName   map[string]*User // by lower-case username
	tokens   map[string]*Token
	sessions map[string]*Session
	boards   map[string]*BoardRec
	dummy    string // hash compared against when the user does not exist, to keep timing alike
}

func hashSecret(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// OpenStore loads (or starts) the state under dir/state.json.
func OpenStore(dir string, now func() time.Time) (*Store, error) {
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &Store{path: filepath.Join(dir, "state.json"), now: now,
		users: map[string]*User{}, byName: map[string]*User{}, tokens: map[string]*Token{}, sessions: map[string]*Session{}, boards: map[string]*BoardRec{}}
	b, err := os.ReadFile(s.path)
	if err == nil {
		var fs fileState
		if err := json.Unmarshal(b, &fs); err != nil {
			return nil, errors.New("auth state is damaged: " + err.Error())
		}
		for _, u := range fs.Users {
			s.users[u.ID] = u
			s.byName[strings.ToLower(u.Username)] = u
		}
		for _, t := range fs.Tokens {
			s.tokens[t.Hash] = t
		}
		for _, se := range fs.Sessions {
			if se.Expires.After(now()) {
				s.sessions[se.Hash] = se
			}
		}
		for id, r := range fs.Boards {
			s.boards[id] = r
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return s, nil
}

// save writes the state; the caller holds s.mu.
func (s *Store) save() error {
	fs := fileState{Boards: s.boards}
	for _, u := range s.users {
		fs.Users = append(fs.Users, u)
	}
	for _, t := range s.tokens {
		fs.Tokens = append(fs.Tokens, t)
	}
	for _, se := range s.sessions {
		if se.Expires.After(s.now()) {
			fs.Sessions = append(fs.Sessions, se)
		}
	}
	sort.Slice(fs.Users, func(i, j int) bool { return fs.Users[i].Created.Before(fs.Users[j].Created) })
	b, err := json.MarshalIndent(fs, "", " ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// UserCount returns how many accounts exist.
func (s *Store) UserCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.users)
}

// CreateUser adds an account. The first account ever becomes an administrator
// whatever admin says. openOnly makes the call fail unless it is the first
// account (self registration with registration closed).
func (s *Store) CreateUser(username, password string, admin, openOnly bool) (*User, error) {
	if err := ValidUsername(username); err != nil {
		return nil, err
	}
	if err := ValidPassword(password); err != nil {
		return nil, err
	}
	hash, err := HashPassword(password) // slow on purpose: outside the lock
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	first := len(s.users) == 0
	if openOnly && !first {
		return nil, ErrRegistrationClosed
	}
	if s.byName[strings.ToLower(username)] != nil {
		return nil, ErrExists
	}
	u := &User{ID: "u" + randomString(12), Username: username, Hash: hash, Admin: admin || first, Created: s.now().UTC()}
	s.users[u.ID] = u
	s.byName[strings.ToLower(username)] = u
	if err := s.save(); err != nil {
		delete(s.users, u.ID)
		delete(s.byName, strings.ToLower(username))
		return nil, err
	}
	return u, nil
}

// ErrRegistrationClosed is returned when self registration is off.
var ErrRegistrationClosed = errors.New("registration is closed: ask an administrator for an account")

// Verify checks a username and password. Unknown users cost the same time as
// wrong passwords.
func (s *Store) Verify(username, password string) (*User, error) {
	s.mu.Lock()
	u := s.byName[strings.ToLower(username)]
	if s.dummy == "" {
		s.dummy, _ = HashPassword("not a real password")
	}
	dummy := s.dummy
	s.mu.Unlock()
	if u == nil {
		CheckPassword(dummy, password)
		return nil, ErrBadLogin
	}
	if !CheckPassword(u.Hash, password) {
		return nil, ErrBadLogin
	}
	return u, nil
}

// UserByID returns the account with that id, or nil.
func (s *Store) UserByID(id string) *User {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.users[id]
}

// UserByName finds an account ignoring case.
func (s *Store) UserByName(name string) *User {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.byName[strings.ToLower(name)]
}

// Users lists all accounts, oldest first.
func (s *Store) Users() []*User {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*User, 0, len(s.users))
	for _, u := range s.users {
		out = append(out, u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created.Before(out[j].Created) })
	return out
}

// NewSession makes a session for a user and returns the cookie value.
func (s *Store) NewSession(userID string, ttl time.Duration) (string, *Session, error) {
	cookie := randomString(32)
	se := &Session{Hash: hashSecret(cookie), UserID: userID, CSRF: randomString(24), Expires: s.now().Add(ttl)}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sessions[se.Hash] = se
	if err := s.save(); err != nil {
		delete(s.sessions, se.Hash)
		return "", nil, err
	}
	return cookie, se, nil
}

// SessionUser resolves a cookie value.
func (s *Store) SessionUser(cookie string) (*User, *Session) {
	if cookie == "" {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	se := s.sessions[hashSecret(cookie)]
	if se == nil || !se.Expires.After(s.now()) {
		return nil, nil
	}
	u := s.users[se.UserID]
	if u == nil {
		return nil, nil
	}
	return u, se
}

// DeleteSession ends the session of a cookie value.
func (s *Store) DeleteSession(cookie string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.sessions[hashSecret(cookie)]; ok {
		delete(s.sessions, hashSecret(cookie))
		_ = s.save()
	}
}

// NewToken makes a personal API token. The plain text is returned once.
func (s *Store) NewToken(userID, name string) (string, *Token, error) {
	plain := "pano_" + randomString(32)
	t := &Token{ID: "t" + randomString(8), UserID: userID, Name: name, Hash: hashSecret(plain), Created: s.now().UTC()}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tokens[t.Hash] = t
	if err := s.save(); err != nil {
		delete(s.tokens, t.Hash)
		return "", nil, err
	}
	return plain, t, nil
}

// TokenUser resolves a plain token.
func (s *Store) TokenUser(plain string) *User {
	if !strings.HasPrefix(plain, "pano_") {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tokens[hashSecret(plain)]
	if t == nil {
		return nil
	}
	return s.users[t.UserID]
}

// Tokens lists the tokens of a user (hashes included, the plain text is gone).
func (s *Store) Tokens(userID string) []*Token {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*Token
	for _, t := range s.tokens {
		if t.UserID == userID {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created.Before(out[j].Created) })
	return out
}

// DeleteToken removes a token of that user; it reports whether one existed.
func (s *Store) DeleteToken(userID, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for h, t := range s.tokens {
		if t.ID == id && t.UserID == userID {
			delete(s.tokens, h)
			_ = s.save()
			return true
		}
	}
	return false
}

// ---- board records ----

// boardRec returns a copy of the record of a board, or nil.
func (s *Store) boardRec(id string) *BoardRec {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.boards[id]
	if r == nil {
		return nil
	}
	c := *r
	c.Members = append([]string(nil), r.Members...)
	return &c
}

// claim records owner as the owner of board unless a record exists already.
// exists is asked under the lock, so two creators cannot both win.
func (s *Store) claim(board, owner string, exists func() bool) (*BoardRec, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.boards[board]; r != nil {
		return r, false
	}
	if exists() {
		return nil, false
	}
	r := &BoardRec{Owner: owner}
	s.boards[board] = r
	if err := s.save(); err != nil {
		delete(s.boards, board)
		return nil, false
	}
	return r, true
}

// updateBoard changes a record (creating an empty one if the board has none).
func (s *Store) updateBoard(board string, fn func(*BoardRec)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.boards[board]
	r := &BoardRec{}
	if old != nil {
		*r = *old
		r.Members = append([]string(nil), old.Members...)
	}
	fn(r)
	s.boards[board] = r
	if err := s.save(); err != nil {
		if old == nil {
			delete(s.boards, board)
		} else {
			s.boards[board] = old
		}
		return err
	}
	return nil
}
