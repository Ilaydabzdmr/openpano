// Package wal is the durable storage of one board: an append-only write-ahead
// log plus an occasional snapshot.
//
// Directory layout:
//
//	snapshot.json   full state at some seq (replaced atomically via rename)
//	wal.log         records after that snapshot
//	wal.corrupt-*   bytes cut off a damaged log tail, kept for inspection
//
// A WAL record is: length (uint32 LE) | CRC-32C of payload (uint32 LE) | payload,
// where payload is the JSON of a doc.Commit. The file starts with the 8-byte
// magic "PANOWAL1".
package wal

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/pano-playground/server/internal/doc"
)

const (
	magic        = "PANOWAL1"
	headerSize   = 8
	maxRecordLen = 16 << 20
)

var crcTable = crc32.MakeTable(crc32.Castagnoli)

// Options tune a Store. NoSync skips fsync and exists only for tests and benchmarks.
type Options struct{ NoSync bool }

// Recovered is what Open found on disk.
type Recovered struct {
	State        *doc.State
	Tail         []doc.Commit // commits replayed from the log on top of the snapshot
	DroppedBytes int64        // bytes cut from a damaged log tail
}

// Store owns the files of one board. It is not safe for concurrent use; the
// board actor is its only user.
type Store struct {
	dir  string
	f    *os.File
	size int64
	opt  Options
}

// Open recovers a board from dir (creating it when empty) and leaves the log
// ready for appending.
func Open(dir string, opt Options) (*Store, *Recovered, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, nil, err
	}
	st := doc.NewState()
	if b, err := os.ReadFile(filepath.Join(dir, "snapshot.json")); err == nil {
		if err := json.Unmarshal(b, st); err != nil {
			return nil, nil, fmt.Errorf("snapshot.json is damaged: %w", err)
		}
		st.Normalize()
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}

	f, err := os.OpenFile(filepath.Join(dir, "wal.log"), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, nil, err
	}
	s := &Store{dir: dir, f: f, opt: opt}
	rec := &Recovered{State: st}
	if err := s.replay(rec); err != nil {
		f.Close()
		return nil, nil, err
	}
	return s, rec, nil
}

func (s *Store) sync(f *os.File) error {
	if s.opt.NoSync {
		return nil
	}
	return f.Sync()
}

func (s *Store) replay(rec *Recovered) error {
	data, err := io.ReadAll(s.f)
	if err != nil {
		return err
	}
	valid := int64(0)
	switch {
	case len(data) == 0:
		// fresh log
	case len(data) < headerSize || string(data[:headerSize]) != magic:
		// header torn or unknown: nothing in here can be trusted
	default:
		valid = headerSize
		for {
			c, n, ok := readRecord(data[valid:])
			if !ok {
				break
			}
			if c.Seq <= rec.State.Seq {
				valid += int64(n) // already contained in the snapshot
				continue
			}
			if c.Seq != rec.State.Seq+1 {
				break // gap: treat like damage
			}
			rec.State.ApplyCommit(c)
			rec.Tail = append(rec.Tail, c)
			valid += int64(n)
		}
	}
	if valid == 0 { // need a header
		if len(data) > 0 {
			s.keepCorrupt(data)
			rec.DroppedBytes = int64(len(data))
		}
		if err := s.f.Truncate(0); err != nil {
			return err
		}
		if _, err := s.f.WriteAt([]byte(magic), 0); err != nil {
			return err
		}
		valid = headerSize
	} else if valid < int64(len(data)) {
		s.keepCorrupt(data[valid:])
		rec.DroppedBytes = int64(len(data)) - valid
		if err := s.f.Truncate(valid); err != nil {
			return err
		}
	}
	if err := s.sync(s.f); err != nil {
		return err
	}
	if _, err := s.f.Seek(valid, io.SeekStart); err != nil {
		return err
	}
	s.size = valid
	return nil
}

func (s *Store) keepCorrupt(b []byte) {
	name := fmt.Sprintf("wal.corrupt-%d", time.Now().UnixNano())
	_ = os.WriteFile(filepath.Join(s.dir, name), b, 0o644)
}

// readRecord parses one record from the start of b. ok is false when b is
// empty, too short, has an implausible length, fails the CRC or does not hold
// a decodable commit: all of those mean "the log ends here".
func readRecord(b []byte) (c doc.Commit, n int, ok bool) {
	if len(b) < 8 {
		return c, 0, false
	}
	l := binary.LittleEndian.Uint32(b[0:4])
	sum := binary.LittleEndian.Uint32(b[4:8])
	if l == 0 || l > maxRecordLen || int(l) > len(b)-8 {
		return c, 0, false
	}
	payload := b[8 : 8+int(l)]
	if crc32.Checksum(payload, crcTable) != sum {
		return c, 0, false
	}
	if err := json.Unmarshal(payload, &c); err != nil {
		return c, 0, false
	}
	return c, 8 + int(l), true
}

func encodeRecord(c doc.Commit) ([]byte, error) {
	payload, err := json.Marshal(c)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	var hdr [8]byte
	binary.LittleEndian.PutUint32(hdr[0:4], uint32(len(payload)))
	binary.LittleEndian.PutUint32(hdr[4:8], crc32.Checksum(payload, crcTable))
	buf.Write(hdr[:])
	buf.Write(payload)
	return buf.Bytes(), nil
}

// Append writes the commits and fsyncs once (group commit). On failure the
// file is cut back to where it was, so a half-written batch never stays.
func (s *Store) Append(cs []doc.Commit) error {
	var buf bytes.Buffer
	for _, c := range cs {
		b, err := encodeRecord(c)
		if err != nil {
			return err
		}
		buf.Write(b)
	}
	if _, err := s.f.Write(buf.Bytes()); err != nil {
		s.rollback()
		return err
	}
	if err := s.sync(s.f); err != nil {
		s.rollback()
		return err
	}
	s.size += int64(buf.Len())
	return nil
}

func (s *Store) rollback() {
	_ = s.f.Truncate(s.size)
	_, _ = s.f.Seek(s.size, io.SeekStart)
}

// Size is the current log size in bytes.
func (s *Store) Size() int64 { return s.size }

// Snapshot stores st atomically and then empties the log. A crash between the
// two steps is harmless: replay skips log records the snapshot already covers.
func (s *Store) Snapshot(st *doc.State) error {
	if err := s.writeSnapshot(st); err != nil {
		return err
	}
	if err := s.f.Truncate(headerSize); err != nil {
		return err
	}
	if _, err := s.f.Seek(headerSize, io.SeekStart); err != nil {
		return err
	}
	if err := s.sync(s.f); err != nil {
		return err
	}
	s.size = headerSize
	return nil
}

func (s *Store) writeSnapshot(st *doc.State) error {
	b, err := st.Marshal()
	if err != nil {
		return err
	}
	tmp := filepath.Join(s.dir, "snapshot.json.tmp")
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := s.sync(f); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(s.dir, "snapshot.json")); err != nil {
		return err
	}
	if s.opt.NoSync {
		return nil
	}
	d, err := os.Open(s.dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// Close closes the log file.
func (s *Store) Close() error { return s.f.Close() }
