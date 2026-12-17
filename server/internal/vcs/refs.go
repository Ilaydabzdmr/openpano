package vcs

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

// ErrRefMoved is returned by Refs.CAS when the ref is not at the value the
// caller expected, i.e. somebody else moved it first. Nothing was changed.
var ErrRefMoved = errors.New("ref moved")

// RefMovedError carries the values for a clear message; errors.Is(err, ErrRefMoved) holds.
type RefMovedError struct {
	Name      string
	Want, Got Hash
}

func (e *RefMovedError) Error() string {
	return fmt.Sprintf("ref %q moved: expected %s, found %s", e.Name, orNone(e.Want), orNone(e.Got))
}
func (e *RefMovedError) Unwrap() error { return ErrRefMoved }

func orNone(h Hash) string {
	if h == "" {
		return "(none)"
	}
	return h.Short()
}

var refNameRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ValidRefName reports whether name may be used as a branch name.
func ValidRefName(name string) bool { return refNameRe.MatchString(name) }

// Refs maps names (branches) to commit hashes, one small file per ref. A ref
// only moves through CAS, so two writers cannot silently overwrite each other.
// The lock makes the read-compare-write one step inside this process; the
// server is one process per data directory (see docs/mimari.md).
type Refs struct {
	dir    string
	noSync bool
	mu     sync.Mutex
}

// OpenRefs opens (creating) dir/refs.
func OpenRefs(dir string, noSync bool) (*Refs, error) {
	r := &Refs{dir: filepath.Join(dir, "refs"), noSync: noSync}
	return r, os.MkdirAll(r.dir, 0o755)
}

func (r *Refs) get(name string) (Hash, error) {
	b, err := os.ReadFile(filepath.Join(r.dir, name))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	h := Hash(strings.TrimSpace(string(b)))
	if !h.Valid() {
		return "", fmt.Errorf("ref %q is damaged", name)
	}
	return h, nil
}

// Get returns the commit a ref points to, or "" when the ref does not exist.
func (r *Refs) Get(name string) (Hash, error) {
	if !ValidRefName(name) {
		return "", fmt.Errorf("bad ref name %q", name)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.get(name)
}

// CAS moves ref name from old to new. old == "" means "the ref must not exist
// yet". A mismatch returns *RefMovedError and changes nothing.
func (r *Refs) CAS(name string, old, new Hash) error {
	if !ValidRefName(name) {
		return fmt.Errorf("bad ref name %q", name)
	}
	if !new.Valid() {
		return errors.New("bad target hash")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	cur, err := r.get(name)
	if err != nil {
		return err
	}
	if cur != old {
		return &RefMovedError{Name: name, Want: old, Got: cur}
	}
	tmp, err := os.CreateTemp(r.dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(string(new) + "\n"); err != nil {
		tmp.Close()
		return err
	}
	if !r.noSync {
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return err
		}
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), filepath.Join(r.dir, name)); err != nil {
		return err
	}
	if !r.noSync {
		return syncDir(r.dir)
	}
	return nil
}

// List returns every ref.
func (r *Refs) List() (map[string]Hash, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	ents, err := os.ReadDir(r.dir)
	if err != nil {
		return nil, err
	}
	out := map[string]Hash{}
	for _, e := range ents {
		if e.IsDir() || !ValidRefName(e.Name()) {
			continue // temp files start with "." and never match
		}
		h, err := r.get(e.Name())
		if err != nil {
			return nil, err
		}
		out[e.Name()] = h
	}
	return out, nil
}
