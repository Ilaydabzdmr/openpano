package auth

import (
	"errors"
	"regexp"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Role is what a user is on one board.
type Role int

const (
	RoleNone   Role = iota // may only knock
	RoleGuest              // let in at the door; ends when they leave
	RoleMember             // on the member list: enters directly
	RoleOwner              // made the board: enters directly, answers knocks
	RoleAdmin              // server administrator: same as owner on every board
)

func (r Role) String() string {
	return [...]string{"none", "guest", "member", "owner", "admin"}[r]
}

// CanEnter says whether the role may read and write the board.
func (r Role) CanEnter() bool { return r >= RoleGuest }

// Manages says whether the role answers knocks and edits the member list.
func (r Role) Manages() bool { return r >= RoleOwner }

// Decision is the answer to a knock.
type Decision int

const (
	Admit Decision = iota + 1
	Deny
)

// KnockInfo is one waiting knock as the owner sees it.
type KnockInfo struct {
	User string    `json:"id"`
	Name string    `json:"name"`
	At   time.Time `json:"at"`
}

// Waiter is a knocking connection. C receives the answer; Cancel withdraws it.
type Waiter struct {
	C      <-chan Decision
	Cancel func()
}

type grant struct {
	at    time.Time
	conns int
	left  time.Time // when the last connection ended (or when the grant was made)
}

type gkey struct{ board, user string }

type knock struct {
	name    string
	at      time.Time
	waiters map[*waiter]struct{}
}

type waiter struct{ c chan Decision }

type watcher struct{ c chan []KnockInfo }

// Access decides who may enter which board.
//
//   - A board has an owner: whoever first opened a board that did not exist.
//     Boards that already existed before accounts did (or on a replica) have no
//     owner; server administrators manage those.
//   - Owner, administrators and members enter directly. Everyone else knocks.
//   - An admitted user holds a grant for that board. It lasts while they stay
//     connected, survives Tolerance without a connection (a page refresh), and
//     ends after MaxGrant at the latest. Grants live in memory: a restart drops them.
type Access struct {
	st        *Store
	now       func() time.Time
	dataDir   string
	NoCreate  bool          // replicas never give ownership: their boards are administrator-managed
	Tolerance time.Duration // how long a grant survives without a connection
	MaxGrant  time.Duration

	mu       sync.Mutex
	grants   map[gkey]*grant
	knocks   map[string]map[string]*knock // board -> user id -> knock
	watchers map[string]map[*watcher]struct{}
}

func newAccess(st *Store, dataDir string, now func() time.Time) *Access {
	return &Access{st: st, now: now, dataDir: dataDir, Tolerance: time.Minute, MaxGrant: 8 * time.Hour,
		grants: map[gkey]*grant{}, knocks: map[string]map[string]*knock{}, watchers: map[string]map[*watcher]struct{}{}}
}

var boardIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func (a *Access) exists(board string) bool {
	if a.dataDir == "" || !boardIDRe.MatchString(board) {
		return false
	}
	_, err := os.Stat(filepath.Join(a.dataDir, board))
	return err == nil
}

// Resolve returns the role of u on a board. With create, a board that does not
// exist yet is given to u (unless this is a replica).
func (a *Access) Resolve(board string, u *User, create bool) Role {
	if u == nil || !boardIDRe.MatchString(board) {
		return RoleNone
	}
	rec := a.st.boardRec(board)
	if rec == nil && create && !a.NoCreate {
		if r, won := a.st.claim(board, u.ID, func() bool { return a.exists(board) }); won {
			rec = r
		} else {
			rec = a.st.boardRec(board)
		}
	}
	switch {
	case u.Admin:
		return RoleAdmin
	case rec != nil && rec.Owner == u.ID:
		return RoleOwner
	case rec != nil && contains(rec.Members, u.ID):
		return RoleMember
	}
	if a.grantValid(board, u.ID) {
		return RoleGuest
	}
	return RoleNone
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// OwnerName is the name shown on the door; "" when administrators manage the board.
func (a *Access) OwnerName(board string) string {
	if rec := a.st.boardRec(board); rec != nil && rec.Owner != "" {
		if u := a.st.UserByID(rec.Owner); u != nil {
			return u.Username
		}
	}
	return ""
}

// ---- grants ----

func (a *Access) grantValid(board, user string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	g := a.grants[gkey{board, user}]
	if g == nil {
		return false
	}
	now := a.now()
	if now.Sub(g.at) >= a.MaxGrant || (g.conns == 0 && now.Sub(g.left) > a.Tolerance) {
		delete(a.grants, gkey{board, user})
		return false
	}
	return true
}

// Attach counts one live connection of user on board; the returned function
// ends it. While a connection exists the grant does not run out of tolerance.
func (a *Access) Attach(board, user string) (detach func()) {
	a.mu.Lock()
	g := a.grants[gkey{board, user}]
	if g != nil {
		g.conns++
	}
	a.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			a.mu.Lock()
			defer a.mu.Unlock()
			if g := a.grants[gkey{board, user}]; g != nil && g.conns > 0 {
				g.conns--
				if g.conns == 0 {
					g.left = a.now()
				}
			}
		})
	}
}

// ---- knocking ----

// ErrNotManager is returned when someone who does not manage a board tries to.
var ErrNotManager = errors.New("only the board owner or an administrator may do that")

// Knock registers u at the door of board and returns the wait handle. Several
// connections of one user share one knock.
func (a *Access) Knock(board string, u *User) *Waiter {
	w := &waiter{c: make(chan Decision, 1)}
	a.mu.Lock()
	if a.knocks[board] == nil {
		a.knocks[board] = map[string]*knock{}
	}
	k := a.knocks[board][u.ID]
	if k == nil {
		k = &knock{name: u.Username, at: a.now(), waiters: map[*waiter]struct{}{}}
		a.knocks[board][u.ID] = k
	}
	k.waiters[w] = struct{}{}
	a.notifyLocked(board)
	a.mu.Unlock()
	var once sync.Once
	return &Waiter{C: w.c, Cancel: func() {
		once.Do(func() {
			a.mu.Lock()
			defer a.mu.Unlock()
			if k := a.knocks[board][u.ID]; k != nil {
				delete(k.waiters, w)
				if len(k.waiters) == 0 {
					delete(a.knocks[board], u.ID)
					a.notifyLocked(board)
				}
			}
		})
	}}
}

// Decide answers the knock of user id on board. by must manage the board.
// Answering a knock nobody makes any more is not an error.
func (a *Access) Decide(board string, by *User, userID string, d Decision) error {
	if !a.Resolve(board, by, false).Manages() {
		return ErrNotManager
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	k := a.knocks[board][userID]
	if k == nil {
		return nil
	}
	if d == Admit {
		now := a.now()
		a.grants[gkey{board, userID}] = &grant{at: now, left: now}
	}
	for w := range k.waiters {
		w.c <- d // buffered 1, one answer per waiter
	}
	delete(a.knocks[board], userID)
	a.notifyLocked(board)
	return nil
}

// Knocks lists who waits at the door of board, oldest first.
func (a *Access) Knocks(board string) []KnockInfo {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.knocksLocked(board)
}

func (a *Access) knocksLocked(board string) []KnockInfo {
	out := []KnockInfo{}
	for id, k := range a.knocks[board] {
		out = append(out, KnockInfo{User: id, Name: k.name, At: k.at})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}

// Watch delivers the knock list of board now and after every change. Only the
// newest list matters, so a slow reader just skips old ones.
func (a *Access) Watch(board string) (<-chan []KnockInfo, func()) {
	w := &watcher{c: make(chan []KnockInfo, 1)}
	a.mu.Lock()
	if a.watchers[board] == nil {
		a.watchers[board] = map[*watcher]struct{}{}
	}
	a.watchers[board][w] = struct{}{}
	w.c <- a.knocksLocked(board)
	a.mu.Unlock()
	return w.c, func() {
		a.mu.Lock()
		delete(a.watchers[board], w)
		a.mu.Unlock()
	}
}

func (a *Access) notifyLocked(board string) {
	list := a.knocksLocked(board)
	for w := range a.watchers[board] {
		select {
		case <-w.c:
		default:
		}
		w.c <- list
	}
}

// ---- members and owner ----

// Members returns the usernames on the member list (managers only).
func (a *Access) Members(board string, by *User) (owner string, members []string, err error) {
	if !a.Resolve(board, by, false).Manages() {
		return "", nil, ErrNotManager
	}
	members = []string{}
	if rec := a.st.boardRec(board); rec != nil {
		for _, id := range rec.Members {
			if u := a.st.UserByID(id); u != nil {
				members = append(members, u.Username)
			}
		}
	}
	return a.OwnerName(board), members, nil
}

// SetMembers replaces the member list. newOwner, if not empty, hands the board over.
func (a *Access) SetMembers(board string, by *User, names []string, newOwner string) error {
	if !a.Resolve(board, by, false).Manages() {
		return ErrNotManager
	}
	var ids []string
	for _, n := range names {
		u := a.st.UserByName(strings.TrimSpace(n))
		if u == nil {
			return errors.New("no such user: " + n)
		}
		if !contains(ids, u.ID) {
			ids = append(ids, u.ID)
		}
	}
	owner := ""
	if newOwner != "" {
		u := a.st.UserByName(newOwner)
		if u == nil {
			return errors.New("no such user: " + newOwner)
		}
		owner = u.ID
	}
	if !a.exists(board) && a.st.boardRec(board) == nil {
		return errors.New("no such board")
	}
	return a.st.updateBoard(board, func(r *BoardRec) {
		r.Members = ids
		if owner != "" {
			r.Owner = owner
		}
	})
}
