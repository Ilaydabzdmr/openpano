// Package ws is the WebSocket front door: it turns JSON frames into calls on a
// board and board output into frames. It holds no board state of its own.
package ws

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/vcs"
)

var idRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

const (
	readLimit  = 1 << 20
	sendBuffer = 512
)

// Handler serves GET /ws?board=<id>.
type Handler struct {
	Hub            *board.Hub
	Svc            *vcs.Service // nil: version commands answer "unsupported"
	OriginPatterns []string
	Auth           *auth.Auth // nil: no accounts, everyone may enter (unit tests only)
	Log            *slog.Logger
}

type inbound struct {
	T      string          `json:"t"`
	V      int             `json:"v"`
	Client string          `json:"client"`
	Name   string          `json:"name"`
	Since  *int64          `json:"since"`
	CS     uint64          `json:"cs"`
	Ops    []doc.Op        `json:"ops"`
	X      *float64        `json:"x"`
	Y      *float64        `json:"y"`
	User   string          `json:"user"`
	RID    string          `json:"rid"`
	Cmd    string          `json:"cmd"`
	Args   json.RawMessage `json:"args"`
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	boardID, branch := r.URL.Query().Get("board"), r.URL.Query().Get("branch")
	if branch == "" {
		branch = vcs.MainBranch
	}
	if !idRe.MatchString(boardID) {
		http.Error(w, "bad board id", http.StatusBadRequest)
		return
	}
	// Who is asking. Nobody gets even the door without an account.
	var user *auth.User
	if h.Auth != nil {
		id := h.Auth.Identify(r)
		if id == nil {
			http.Error(w, "login required", http.StatusUnauthorized)
			return
		}
		user = id.User
	}
	ip := ""
	if h.Auth != nil {
		ip = h.Auth.ClientIP(r)
	}
	// Only the main branch is created by visiting, and so only there does a first visit claim ownership.
	role := h.role(boardID, user, branch == vcs.MainBranch)

	var bd *board.Board
	if role.CanEnter() {
		var err error
		if bd, err = h.open(w, boardID, branch); err != nil {
			return
		}
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.OriginPatterns})
	if err != nil {
		return // Accept already replied
	}
	conn.SetReadLimit(readLimit)
	defer conn.CloseNow()
	ctx := r.Context()

	// The first frame must be a hello.
	hctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	hello, err := readFrame(hctx, conn)
	cancel()
	if err != nil || hello.T != "hello" || hello.V != board.ProtocolVersion || !idRe.MatchString(hello.Client) {
		conn.Close(websocket.StatusPolicyViolation, "expected hello v1 with a valid client id")
		return
	}
	name := strings.TrimSpace(hello.Name)
	if user != nil {
		name = user.Username // presence shows the account, never a name the page made up
	}
	if name == "" {
		name = "anonim"
	}
	if utf8.RuneCountInString(name) > 40 {
		name = string([]rune(name)[:40])
	}
	cl := board.NewClient(hello.Client, name, sendBuffer)
	since := int64(-1)
	if hello.Since != nil && *hello.Since >= 0 {
		since = *hello.Since
	}

	ctx, stop := context.WithCancel(ctx)
	defer stop()
	go writeLoop(ctx, conn, cl, stop, h.Log)

	// One reader for the whole connection, so the door can wait for a decision and still hear "cancel".
	frames := make(chan inbound, 32)
	go func() {
		defer close(frames)
		for {
			m, err := readFrame(ctx, conn)
			if err != nil {
				if !errors.Is(err, context.Canceled) && websocket.CloseStatus(err) == -1 {
					h.Log.Debug("read ended", "client", cl.ID, "err", err)
				}
				return
			}
			select {
			case frames <- m:
			case <-ctx.Done():
				return
			}
		}
	}()

	s := &session{h: h, cl: cl, boardID: boardID, branch: branch, user: user, ip: ip}
	if !role.CanEnter() {
		role = s.door(ctx, frames, conn)
		if !role.CanEnter() {
			return
		}
		var err error
		if bd, err = h.open(nil, boardID, branch); err != nil {
			conn.Close(websocket.StatusInternalError, "board unavailable")
			return
		}
	}
	s.role = role
	if user != nil {
		defer h.Auth.Access.Attach(boardID, user.ID)()
	}
	go h.forwardEvents(ctx, boardID, bd, cl)

	s.mu.Lock()
	s.bd = bd
	s.mu.Unlock()
	bd.Join(cl, since)
	if user != nil {
		s.push(mustJSON(map[string]any{"t": "role", "role": role.String(), "user": user.ID}))
	}
	defer func() {
		s.mu.Lock()
		s.bd, s.done = nil, true
		s.mu.Unlock()
		bd.Leave(cl)
	}()
	if h.Auth != nil && role.Manages() {
		go s.watchKnocks(ctx)
	}

	recheck := time.NewTicker(3 * time.Second)
	defer recheck.Stop()
	for {
		var m inbound
		var ok bool
		select {
		case m, ok = <-frames:
			if !ok {
				return
			}
		case <-recheck.C:
			if !s.stillAllowed() {
				conn.Close(websocket.StatusPolicyViolation, "access ended")
				return
			}
			continue
		case <-ctx.Done():
			return
		}
		switch m.T {
		case "txn", "cursor", "vc":
			if !s.stillAllowed() {
				conn.Close(websocket.StatusPolicyViolation, "access ended")
				return
			}
		}
		switch m.T {
		case "txn":
			if h.Auth != nil {
				if ok, wait := h.Auth.AllowOps(user, ip, max(1, len(m.Ops))); !ok {
					s.push(mustJSON(map[string]any{"t": "reject", "cs": m.CS, "reason": "rate limit: too many changes, retry in " + wait.Round(100*time.Millisecond).String()}))
					continue
				}
			}
			bd.Submit(cl, m.CS, m.Ops)
		case "cursor":
			bd.Cursor(cl, m.X, m.Y)
		case "vc":
			// Version commands run here, in the read loop: one at a time per
			// connection, answered through the board so order with commits holds.
			bd.Reply(cl, mustJSON(h.runVC(boardID, branch, name, m)))
		case "admit", "deny":
			if h.Auth == nil || !role.Manages() {
				continue
			}
			d := auth.Admit
			if m.T == "deny" {
				d = auth.Deny
			}
			if err := h.Auth.Access.Decide(boardID, user, m.User, d); err != nil {
				h.Log.Debug("decide refused", "err", err)
			}
		case "ping":
			// keep-alive from the page; nothing to do
		default:
			conn.Close(websocket.StatusPolicyViolation, "unknown message type")
			return
		}
	}
}

// role is the caller's role; with no Auth configured everyone is an owner.
func (h *Handler) role(boardID string, u *auth.User, create bool) auth.Role {
	if h.Auth == nil {
		return auth.RoleOwner
	}
	return h.Auth.Access.Resolve(boardID, u, create)
}

// open gets the board; with w set it also answers the HTTP error.
func (h *Handler) open(w http.ResponseWriter, boardID, branch string) (*board.Board, error) {
	bd, err := h.Hub.GetBranch(boardID, branch)
	if err != nil && w != nil {
		code := http.StatusBadRequest
		if isNoBranch(err) {
			code = http.StatusNotFound
		}
		http.Error(w, err.Error(), code)
	}
	return bd, err
}

// session is the per-connection state shared by the read loop and its helpers.
type session struct {
	h       *Handler
	cl      *board.Client
	boardID string
	branch  string
	user    *auth.User
	ip      string
	role    auth.Role

	mu   sync.Mutex
	bd   *board.Board // nil until joined
	done bool         // left: cl.Send is closed, nothing may be sent
}

// push sends one frame to this connection: through the board once joined (so order holds), straight to the writer before.
func (s *session) push(b []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return
	}
	if s.bd != nil {
		s.bd.Reply(s.cl, b)
		return
	}
	select {
	case s.cl.Send <- b:
	default:
	}
}

func (s *session) stillAllowed() bool {
	if s.h.Auth == nil {
		return true
	}
	return s.h.role(s.boardID, s.user, false).CanEnter()
}

// watchKnocks keeps the owner's inbox live until the connection ends.
func (s *session) watchKnocks(ctx context.Context) {
	ch, stop := s.h.Auth.Access.Watch(s.boardID)
	defer stop()
	for {
		select {
		case list := <-ch:
			if list == nil {
				list = []auth.KnockInfo{}
			}
			s.push(mustJSON(map[string]any{"t": "knocks", "list": list}))
		case <-ctx.Done():
			return
		}
	}
}

// door runs while the user may not enter: it tells them who owns the board, takes their knock and
// waits for the answer. It returns the role they have when it ends (None: the connection is over).
func (s *session) door(ctx context.Context, frames <-chan inbound, conn *websocket.Conn) auth.Role {
	acc := s.h.Auth.Access
	state := func(st string, extra map[string]any) {
		m := map[string]any{"t": "door", "state": st, "owner": acc.OwnerName(s.boardID)}
		for k, v := range extra {
			m[k] = v
		}
		s.push(mustJSON(m))
	}
	state("closed", nil)
	var wt *auth.Waiter
	var answer <-chan auth.Decision
	defer func() {
		if wt != nil {
			wt.Cancel()
		}
	}()
	recheck := time.NewTicker(3 * time.Second)
	defer recheck.Stop()
	for {
		select {
		case m, ok := <-frames:
			if !ok {
				return auth.RoleNone
			}
			switch m.T {
			case "knock":
				if wt != nil {
					continue
				}
				if ok, wait := s.h.Auth.AllowKnock(s.user, s.ip); !ok {
					state("closed", map[string]any{"limited": int(wait.Seconds()) + 1})
					continue
				}
				wt = acc.Knock(s.boardID, s.user)
				answer = wt.C
				state("waiting", nil)
			case "cancel":
				if wt != nil {
					wt.Cancel()
					wt, answer = nil, nil
				}
				state("closed", nil)
			case "ping", "txn", "cursor":
				// a reconnecting page may still send what it had queued; the client resends after "open"
			default:
				conn.Close(websocket.StatusPolicyViolation, "the door is closed")
				return auth.RoleNone
			}
		case d := <-answer:
			wt, answer = nil, nil
			if d == auth.Deny {
				state("rejected", nil)
				continue
			}
			if r := s.h.role(s.boardID, s.user, false); r.CanEnter() {
				state("open", nil)
				return r
			}
			state("closed", nil)
		case <-recheck.C:
			// admitted from another tab, added to the member list, or the grant ran out meanwhile
			if r := s.h.role(s.boardID, s.user, false); r.CanEnter() {
				state("open", nil)
				return r
			}
		case <-ctx.Done():
			return auth.RoleNone
		}
	}
}

func readFrame(ctx context.Context, conn *websocket.Conn) (inbound, error) {
	var m inbound
	typ, data, err := conn.Read(ctx)
	if err != nil {
		return m, err
	}
	if typ != websocket.MessageText {
		return m, errors.New("binary frames are not used")
	}
	return m, json.Unmarshal(data, &m)
}

// writeLoop is the only writer of the connection. It ends when the board
// closes cl.Send (client cut off or board closed) or a write fails.
func writeLoop(ctx context.Context, conn *websocket.Conn, cl *board.Client, stop context.CancelFunc, log *slog.Logger) {
	defer stop()
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		select {
		case msg, ok := <-cl.Send:
			if !ok {
				conn.Close(websocket.StatusTryAgainLater, "resync")
				return
			}
			wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Write(wctx, websocket.MessageText, msg)
			cancel()
			if err != nil {
				return
			}
		case <-ping.C:
			pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"t":"vc.err","code":"storage","reason":"cannot encode reply"}`)
	}
	return b
}
