// Package vcs is the versioning layer: a content-addressed, immutable object
// store (blob / tree / commit), refs that move by compare-and-swap, and the
// log / diff / revert / branch / merge logic on top. The live board does not
// know about it; it only offers an actor entry point to apply server ops.
package vcs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"sync/atomic"
)

// Object kinds.
const (
	KindBlob   = "blob"
	KindTree   = "tree"
	KindCommit = "commit"
)

// Hash is the lowercase hex SHA-256 of an object (header + content).
type Hash string

var hashRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Valid reports whether h looks like a hash (also guards against path tricks).
func (h Hash) Valid() bool { return hashRe.MatchString(string(h)) }

// Short is the first 10 hex digits, for display.
func (h Hash) Short() string {
	if len(h) < 10 {
		return string(h)
	}
	return string(h[:10])
}

// ErrNotFound is returned for a hash that is not in the store.
var ErrNotFound = errors.New("object not found")

// Stats counts what Put did, so tests can prove deduplication.
type Stats struct{ Written, Deduped int64 }

// Store keeps objects as files: objects/<2 hex>/<62 hex>. An object file is
// "<kind> <len>\0<content>" and is never modified. Writes go to a temp file,
// are fsynced, renamed into place and the directory is fsynced, so a crash
// leaves either the whole object or nothing.
type Store struct {
	dir     string
	noSync  bool
	written atomic.Int64
	deduped atomic.Int64
}

// OpenStore opens (creating) the object store under dir/objects.
func OpenStore(dir string, noSync bool) (*Store, error) {
	s := &Store{dir: filepath.Join(dir, "objects"), noSync: noSync}
	if err := os.MkdirAll(filepath.Join(s.dir, "tmp"), 0o755); err != nil {
		return nil, err
	}
	// temp files left by a crash are garbage by definition
	old, _ := filepath.Glob(filepath.Join(s.dir, "tmp", "*"))
	for _, f := range old {
		_ = os.Remove(f)
	}
	return s, nil
}

// Stats returns the counters since the store was opened.
func (s *Store) Stats() Stats { return Stats{s.written.Load(), s.deduped.Load()} }

func encode(kind string, data []byte) []byte {
	head := kind + " " + strconv.Itoa(len(data)) + "\x00"
	out := make([]byte, 0, len(head)+len(data))
	return append(append(out, head...), data...)
}

// HashOf returns the hash an object of that kind and content has.
func HashOf(kind string, data []byte) Hash {
	sum := sha256.Sum256(encode(kind, data))
	return Hash(hex.EncodeToString(sum[:]))
}

func (s *Store) path(h Hash) string { return filepath.Join(s.dir, string(h[:2]), string(h[2:])) }

// Has reports whether the object exists.
func (s *Store) Has(h Hash) bool {
	if !h.Valid() {
		return false
	}
	_, err := os.Stat(s.path(h))
	return err == nil
}

// Put stores an object and returns its hash. fresh is false when the same
// bytes were already stored (nothing is written then).
func (s *Store) Put(kind string, data []byte) (h Hash, fresh bool, err error) {
	h = HashOf(kind, data)
	if s.Has(h) {
		s.deduped.Add(1)
		return h, false, nil
	}
	enc := encode(kind, data)
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "obj-*")
	if err != nil {
		return "", false, err
	}
	defer os.Remove(tmp.Name()) // no-op after a successful rename
	if _, err := tmp.Write(enc); err != nil {
		tmp.Close()
		return "", false, err
	}
	if !s.noSync {
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return "", false, err
		}
	}
	if err := tmp.Close(); err != nil {
		return "", false, err
	}
	final := s.path(h)
	if err := os.MkdirAll(filepath.Dir(final), 0o755); err != nil {
		return "", false, err
	}
	if err := os.Rename(tmp.Name(), final); err != nil {
		return "", false, err
	}
	if !s.noSync {
		if err := syncDir(filepath.Dir(final)); err != nil {
			return "", false, err
		}
	}
	s.written.Add(1)
	return h, true, nil
}

// Get reads an object and checks it against its hash (a flipped bit on disk
// is reported, not served).
func (s *Store) Get(h Hash) (kind string, data []byte, err error) {
	if !h.Valid() {
		return "", nil, fmt.Errorf("bad hash %q", string(h))
	}
	raw, err := os.ReadFile(s.path(h))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, err
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != string(h) {
		return "", nil, fmt.Errorf("object %s is damaged (hash mismatch)", h.Short())
	}
	nul := bytes.IndexByte(raw, 0)
	if nul < 0 {
		return "", nil, fmt.Errorf("object %s has no header", h.Short())
	}
	var n int
	if _, err := fmt.Sscanf(string(raw[:nul]), "%s %d", &kind, &n); err != nil || n != len(raw)-nul-1 {
		return "", nil, fmt.Errorf("object %s has a bad header", h.Short())
	}
	return kind, raw[nul+1:], nil
}

// PutBlob stores raw bytes (card blobs, and later image/file bytes).
func (s *Store) PutBlob(data []byte) (Hash, bool, error) { return s.Put(KindBlob, data) }

// GetBlob reads a blob; other kinds are refused.
func (s *Store) GetBlob(h Hash) ([]byte, error) {
	k, d, err := s.Get(h)
	if err != nil {
		return nil, err
	}
	if k != KindBlob {
		return nil, fmt.Errorf("object %s is a %s, not a blob", h.Short(), k)
	}
	return d, nil
}

// All lists every stored hash (used by fsck and tests).
func (s *Store) All() ([]Hash, error) {
	var out []Hash
	dirs, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	for _, d := range dirs {
		if !d.IsDir() || len(d.Name()) != 2 {
			continue
		}
		files, err := os.ReadDir(filepath.Join(s.dir, d.Name()))
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			if h := Hash(d.Name() + f.Name()); h.Valid() {
				out = append(out, h)
			}
		}
	}
	return out, nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
