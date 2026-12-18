// Package blob is the HTTP door to the content-addressed store for the bytes
// of file-bearing cards (image, audio, video, file). A card holds only the
// SHA-256 the upload returns; the same bytes uploaded twice are stored once.
package blob

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pano-playground/server/internal/vcs"
)

// DefaultMax is the default size limit of one upload.
const DefaultMax = 25 << 20

// allowed lists the content types an upload may declare. SVG and HTML are not
// on it on purpose: they can carry script.
var allowed = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true,
	"audio/mpeg": true, "audio/ogg": true, "audio/wav": true, "audio/x-wav": true, "audio/wave": true, "audio/mp4": true, "audio/webm": true, "audio/aac": true,
	"video/mp4": true, "video/webm": true, "video/ogg": true, "video/quicktime": true,
	"application/pdf": true, "application/zip": true, "text/plain": true, "application/octet-stream": true,
}

// inline lists what the server sends back for the browser to show itself.
// Anything else is served as a download.
var inline = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true,
	"audio/mpeg": true, "audio/ogg": true, "audio/wave": true, "audio/aiff": true, "application/ogg": true,
	"video/mp4": true, "video/webm": true, "video/ogg": true, "audio/mp4": true, "audio/webm": true,
	"application/pdf": true,
}

// Handler serves POST /api/blobs?board=ID and GET /api/blobs/HASH?board=ID.
// Blobs live in the object store of the board, next to its commits.
type Handler struct {
	Dir     string   // data directory (the one the hub uses)
	Max     int64    // size limit of one upload; DefaultMax when 0
	NoSync  bool     // skip fsync (tests)
	Origins []string // host patterns allowed to call from a browser, like the WebSocket ones
	ValidID func(string) bool
	// Gate decides who may touch a board's blobs. It answers the HTTP error itself and
	// returns false to stop. nil: open (tests).
	Gate func(w http.ResponseWriter, r *http.Request, board string, upload bool) bool
	Log     *slog.Logger

	mu     sync.Mutex
	stores map[string]*vcs.Store
}

func (h *Handler) max() int64 {
	if h.Max > 0 {
		return h.Max
	}
	return DefaultMax
}

func (h *Handler) store(board string) (*vcs.Store, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s := h.stores[board]; s != nil {
		return s, nil
	}
	s, err := vcs.OpenStore(path.Join(h.Dir, board), h.NoSync)
	if err != nil {
		return nil, err
	}
	if h.stores == nil {
		h.stores = map[string]*vcs.Store{}
	}
	h.stores[board] = s
	return s, nil
}

func (h *Handler) originOK(origin, host string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if u.Host == host {
		return true
	}
	for _, p := range h.Origins {
		if ok, _ := path.Match(strings.TrimSpace(p), u.Host); ok {
			return true
		}
	}
	return false
}

func fail(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// ServeHTTP routes /api/blobs and /api/blobs/HASH.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if o := r.Header.Get("Origin"); o != "" {
		if !h.originOK(o, r.Host) {
			fail(w, http.StatusForbidden, "origin not allowed")
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", o)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-CSRF-Token, Authorization")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	board := r.URL.Query().Get("board")
	if h.ValidID != nil && !h.ValidID(board) {
		fail(w, http.StatusBadRequest, "bad board id")
		return
	}
	if h.Gate != nil && !h.Gate(w, r, board, r.Method == http.MethodPost) {
		return
	}
	rest := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/api/blobs"), "/")
	switch {
	case rest == "" && r.Method == http.MethodPost:
		h.upload(w, r, board)
	case rest != "" && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		h.download(w, r, board, vcs.Hash(rest))
	default:
		w.Header().Set("Allow", "GET, HEAD, POST, OPTIONS")
		fail(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *Handler) upload(w http.ResponseWriter, r *http.Request, board string) {
	typ, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || !allowed[typ] {
		fail(w, http.StatusUnsupportedMediaType, "content type not allowed")
		return
	}
	if r.ContentLength > h.max() {
		fail(w, http.StatusRequestEntityTooLarge, "too large (limit "+strconv.FormatInt(h.max(), 10)+" bytes)")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, h.max()))
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		fail(w, http.StatusRequestEntityTooLarge, "too large (limit "+strconv.FormatInt(h.max(), 10)+" bytes)")
		return
	}
	if err != nil {
		fail(w, http.StatusBadRequest, "cannot read body")
		return
	}
	if len(data) == 0 {
		fail(w, http.StatusBadRequest, "empty body")
		return
	}
	// a declared image must be one: the bytes decide, not the header
	if strings.HasPrefix(typ, "image/") && !strings.HasPrefix(http.DetectContentType(data), "image/") {
		fail(w, http.StatusUnsupportedMediaType, "bytes are not an image")
		return
	}
	st, err := h.store(board)
	if err != nil {
		h.logErr("open store", err)
		fail(w, http.StatusInternalServerError, "storage error")
		return
	}
	hash, fresh, err := st.PutBlob(data)
	if err != nil {
		h.logErr("put blob", err)
		fail(w, http.StatusInternalServerError, "storage error")
		return
	}
	code := http.StatusCreated
	if !fresh {
		code = http.StatusOK
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"hash": hash, "size": len(data), "fresh": fresh})
}

func (h *Handler) download(w http.ResponseWriter, r *http.Request, board string, hash vcs.Hash) {
	if !hash.Valid() {
		fail(w, http.StatusBadRequest, "bad hash")
		return
	}
	st, err := h.store(board)
	if err != nil {
		h.logErr("open store", err)
		fail(w, http.StatusInternalServerError, "storage error")
		return
	}
	data, err := st.GetBlob(hash)
	if errors.Is(err, vcs.ErrNotFound) {
		fail(w, http.StatusNotFound, "no such blob")
		return
	}
	if err != nil {
		// a commit or tree hash is not a blob; a damaged object is reported, not served
		fail(w, http.StatusNotFound, "no such blob")
		return
	}
	// The type comes from the bytes, never from the uploader.
	typ, _, _ := strings.Cut(http.DetectContentType(data), ";")
	hd := w.Header()
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	hd.Set("Cache-Control", "private, max-age=31536000, immutable")
	hd.Set("ETag", `"`+string(hash)+`"`)
	if inline[typ] {
		hd.Set("Content-Type", typ)
	} else {
		hd.Set("Content-Type", "application/octet-stream")
		hd.Set("Content-Disposition", "attachment")
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

func (h *Handler) logErr(what string, err error) {
	if h.Log != nil {
		h.Log.Error("blob: "+what, "err", err)
	}
}
