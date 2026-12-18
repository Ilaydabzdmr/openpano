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
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"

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
	RID    string          `json:"rid"`
	Cmd    string          `json:"cmd"`
	Args   json.RawMessage `json:"args"`
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	boardID, branch := r.URL.Query().Get("board"), r.URL.Query().Get("branch")
	if branch == "" {
		branch = vcs.MainBranch
	}
	bd, err := h.Hub.GetBranch(boardID, branch)
	if err != nil {
		code := http.StatusBadRequest
		if isNoBranch(err) {
			code = http.StatusNotFound
		}
		http.Error(w, err.Error(), code)
		return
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
	go h.forwardEvents(ctx, boardID, bd, cl)

	bd.Join(cl, since)
	defer bd.Leave(cl)

	for {
		m, err := readFrame(ctx, conn)
		if err != nil {
			if !errors.Is(err, context.Canceled) && websocket.CloseStatus(err) == -1 {
				h.Log.Debug("read ended", "client", cl.ID, "err", err)
			}
			return
		}
		switch m.T {
		case "txn":
			bd.Submit(cl, m.CS, m.Ops)
		case "cursor":
			bd.Cursor(cl, m.X, m.Y)
		case "vc":
			// Version commands run here, in the read loop: one at a time per
			// connection, answered through the board so order with commits holds.
			bd.Reply(cl, mustJSON(h.runVC(boardID, branch, name, m)))
		case "ping":
			// keep-alive from the page; nothing to do
		default:
			conn.Close(websocket.StatusPolicyViolation, "unknown message type")
			return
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
