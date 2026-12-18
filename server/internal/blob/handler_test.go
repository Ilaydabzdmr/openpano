package blob

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/vcs"
)

// 1x1 PNG
var png = []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 'I', 'H', 'D', 'R', 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89}

func newH(t *testing.T, max int64) *Handler {
	return &Handler{Dir: t.TempDir(), Max: max, NoSync: true, ValidID: board.ValidID, Origins: []string{"localhost:*"}}
}

func do(h http.Handler, method, url, typ string, body []byte, hdr ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, url, bytes.NewReader(body))
	if typ != "" {
		r.Header.Set("Content-Type", typ)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestUploadDedupAndDownload(t *testing.T) {
	h := newH(t, 0)
	sum := sha256.Sum256(append([]byte("blob 33\x00"), png...))
	want := hex.EncodeToString(sum[:])
	a := do(h, "POST", "/api/blobs?board=b1", "image/png", png)
	if a.Code != http.StatusCreated {
		t.Fatalf("first upload: %d %s", a.Code, a.Body)
	}
	var res struct {
		Hash  string
		Size  int
		Fresh bool
	}
	_ = json.Unmarshal(a.Body.Bytes(), &res)
	if res.Hash != want || res.Size != len(png) || !res.Fresh {
		t.Fatalf("got %+v, want hash %s", res, want)
	}
	b := do(h, "POST", "/api/blobs?board=b1", "image/png; charset=binary", png)
	_ = json.Unmarshal(b.Body.Bytes(), &res)
	if b.Code != http.StatusOK || res.Hash != want || res.Fresh {
		t.Fatalf("second upload should dedup: %d %+v", b.Code, res)
	}
	g := do(h, "GET", "/api/blobs/"+want+"?board=b1", "", nil)
	if g.Code != 200 || !bytes.Equal(g.Body.Bytes(), png) || g.Header().Get("Content-Type") != "image/png" || g.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("download: %d %v", g.Code, g.Header())
	}
	// blobs belong to a board
	if o := do(h, "GET", "/api/blobs/"+want+"?board=b2", "", nil); o.Code != 404 {
		t.Fatalf("other board saw the blob: %d", o.Code)
	}
}

func TestUploadRejects(t *testing.T) {
	h := newH(t, 100)
	cases := []struct {
		name string
		typ  string
		body []byte
		url  string
		code int
	}{
		{"too big", "image/png", append(append([]byte{}, png...), make([]byte, 100)...), "/api/blobs?board=b", 413},
		{"svg not allowed", "image/svg+xml", []byte("<svg/>"), "/api/blobs?board=b", 415},
		{"html not allowed", "text/html", []byte("<script>"), "/api/blobs?board=b", 415},
		{"no content type", "", []byte("x"), "/api/blobs?board=b", 415},
		{"image that is not", "image/png", []byte("not an image at all"), "/api/blobs?board=b", 415},
		{"empty", "application/pdf", nil, "/api/blobs?board=b", 400},
		{"bad board", "application/pdf", []byte("x"), "/api/blobs?board=../x", 400},
		{"no board", "application/pdf", []byte("x"), "/api/blobs", 400},
	}
	for _, c := range cases {
		if w := do(h, "POST", c.url, c.typ, c.body); w.Code != c.code {
			t.Errorf("%s: got %d, want %d (%s)", c.name, w.Code, c.code, strings.TrimSpace(w.Body.String()))
		}
	}
	// size limit also when the length is not declared up front
	r := httptest.NewRequest("POST", "/api/blobs?board=b", strings.NewReader(strings.Repeat("a", 500)))
	r.Header.Set("Content-Type", "text/plain")
	r.ContentLength = -1
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 413 {
		t.Errorf("chunked body over the limit: %d", w.Code)
	}
}

func TestDownloadErrors(t *testing.T) {
	h := newH(t, 0)
	if w := do(h, "GET", "/api/blobs/"+strings.Repeat("a", 64)+"?board=b", "", nil); w.Code != 404 {
		t.Errorf("unknown hash: %d", w.Code)
	}
	if w := do(h, "GET", "/api/blobs/zzz?board=b", "", nil); w.Code != 400 {
		t.Errorf("malformed hash: %d", w.Code)
	}
	// a commit/tree object is not served as a blob
	st, _ := vcs.OpenStore(h.Dir+"/b", true)
	tree, _, _ := st.Put("tree", []byte("x"))
	if w := do(h, "GET", "/api/blobs/"+string(tree)+"?board=b", "", nil); w.Code != 404 {
		t.Errorf("non-blob object: %d", w.Code)
	}
	if w := do(h, "DELETE", "/api/blobs/"+string(tree)+"?board=b", "", nil); w.Code != 405 {
		t.Errorf("delete: %d", w.Code)
	}
}

func TestUnsafeTypesAreDownloads(t *testing.T) {
	h := newH(t, 0)
	body := []byte("<html><script>alert(1)</script></html>")
	w := do(h, "POST", "/api/blobs?board=b", "text/plain", body)
	var res struct{ Hash string }
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	g := do(h, "GET", "/api/blobs/"+res.Hash+"?board=b", "", nil)
	if g.Header().Get("Content-Type") != "application/octet-stream" || g.Header().Get("Content-Disposition") != "attachment" {
		t.Fatalf("html bytes must be a download: %v", g.Header())
	}
}

func TestOrigin(t *testing.T) {
	h := newH(t, 0)
	if w := do(h, "POST", "/api/blobs?board=b", "text/plain", []byte("x"), "Origin", "http://evil.example"); w.Code != 403 {
		t.Errorf("foreign origin: %d", w.Code)
	}
	w := do(h, "POST", "/api/blobs?board=b", "text/plain", []byte("x"), "Origin", "http://localhost:5173")
	if w.Code != 201 || w.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
		t.Errorf("dev origin: %d %v", w.Code, w.Header())
	}
	if w := do(h, "OPTIONS", "/api/blobs?board=b", "", nil, "Origin", "http://localhost:5173"); w.Code != 204 {
		t.Errorf("preflight: %d", w.Code)
	}
}

func TestGateStopsUploadAndDownload(t *testing.T) {
	h := newH(t, 0)
	var seen []string
	h.Gate = func(w http.ResponseWriter, r *http.Request, board string, upload bool) bool {
		seen = append(seen, r.Method+" "+board)
		http.Error(w, "no", http.StatusForbidden)
		return false
	}
	for _, m := range []string{"POST", "GET"} {
		req := httptest.NewRequest(m, "/api/blobs/"+strings.Repeat("a", 64)+"?board=room", strings.NewReader("x"))
		req.Header.Set("Content-Type", "image/png")
		if m == "POST" {
			req.URL.Path = "/api/blobs"
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s: %d", m, w.Code)
		}
	}
	if len(seen) != 2 {
		t.Fatalf("gate calls: %v", seen)
	}
}
