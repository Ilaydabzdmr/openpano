package wal

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/pano-playground/server/internal/doc"
)

func commit(seq uint64) doc.Commit {
	id := "c" + strconv.FormatUint(seq, 10)
	return doc.Commit{Seq: seq, Client: "A", CS: seq, At: 1, Ops: []doc.Op{{
		Type: doc.OpCardCreate, ID: id, Kind: "note", Stamp: doc.Stamp{Wall: int64(seq), Client: "A"},
		Fields: map[string]json.RawMessage{"text": json.RawMessage(`"t` + id + `"`)},
	}}}
}

func stateAfter(n uint64) string {
	s := doc.NewState()
	for i := uint64(1); i <= n; i++ {
		s.ApplyCommit(commit(i))
	}
	b, _ := s.Marshal()
	return string(b)
}

func marshal(s *doc.State) string { b, _ := s.Marshal(); return string(b) }

func open(t *testing.T, dir string) (*Store, *Recovered) {
	t.Helper()
	s, rec, err := Open(dir, Options{NoSync: true})
	if err != nil {
		t.Fatal(err)
	}
	return s, rec
}

func fill(t *testing.T, s *Store, from, to uint64) {
	t.Helper()
	for i := from; i <= to; i++ {
		if err := s.Append([]doc.Commit{commit(i)}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReplayRebuildsState(t *testing.T) {
	dir := t.TempDir()
	s, rec := open(t, dir)
	if rec.State.Seq != 0 {
		t.Fatal("fresh board not empty")
	}
	// one group commit of three, then two single ones
	if err := s.Append([]doc.Commit{commit(1), commit(2), commit(3)}); err != nil {
		t.Fatal(err)
	}
	fill(t, s, 4, 5)
	s.Close()

	_, rec = open(t, dir)
	if got, want := marshal(rec.State), stateAfter(5); got != want {
		t.Errorf("replayed state differs\n got %s\nwant %s", got, want)
	}
	if len(rec.Tail) != 5 || rec.DroppedBytes != 0 {
		t.Errorf("tail=%d dropped=%d", len(rec.Tail), rec.DroppedBytes)
	}
}

// Cutting the file at every possible byte inside the last record must give the
// state of the records before it, never an error.
func TestTornTailIsSkippedAtEveryCutPoint(t *testing.T) {
	dir := t.TempDir()
	s, _ := open(t, dir)
	fill(t, s, 1, 4)
	s.Close()
	path := filepath.Join(dir, "wal.log")
	full, _ := os.ReadFile(path)
	last, _ := encodeRecord(commit(4))
	start := len(full) - len(last)

	for cut := start; cut < len(full); cut++ {
		d := t.TempDir()
		if err := os.WriteFile(filepath.Join(d, "wal.log"), full[:cut], 0o644); err != nil {
			t.Fatal(err)
		}
		s2, rec := open(t, d)
		if got, want := marshal(rec.State), stateAfter(3); got != want {
			t.Fatalf("cut at %d: state differs", cut)
		}
		if rec.DroppedBytes != int64(cut-start) {
			t.Fatalf("cut at %d: dropped %d", cut, rec.DroppedBytes)
		}
		// the log must be usable again: append seq 4 and reopen
		fill(t, s2, 4, 4)
		s2.Close()
		_, rec = open(t, d)
		if marshal(rec.State) != stateAfter(4) {
			t.Fatalf("cut at %d: append after recovery lost data", cut)
		}
	}
}

func TestBitFlipInLastRecordFailsCRC(t *testing.T) {
	dir := t.TempDir()
	s, _ := open(t, dir)
	fill(t, s, 1, 3)
	s.Close()
	path := filepath.Join(dir, "wal.log")
	b, _ := os.ReadFile(path)
	b[len(b)-5] ^= 0x01 // inside the payload of record 3
	os.WriteFile(path, b, 0o644)

	_, rec := open(t, dir)
	if marshal(rec.State) != stateAfter(2) || rec.DroppedBytes == 0 {
		t.Errorf("seq=%d dropped=%d", rec.State.Seq, rec.DroppedBytes)
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "wal.corrupt-*"))
	if len(matches) != 1 {
		t.Errorf("damaged bytes not kept for inspection: %v", matches)
	}
}

func TestGarbageLengthDoesNotAllocateOrPanic(t *testing.T) {
	dir := t.TempDir()
	s, _ := open(t, dir)
	fill(t, s, 1, 2)
	s.Close()
	f, _ := os.OpenFile(filepath.Join(dir, "wal.log"), os.O_APPEND|os.O_WRONLY, 0)
	f.Write([]byte{0xff, 0xff, 0xff, 0xff, 1, 2, 3, 4, 5})
	f.Close()
	_, rec := open(t, dir)
	if marshal(rec.State) != stateAfter(2) {
		t.Error("state wrong")
	}
}

func TestSequenceGapStopsReplay(t *testing.T) {
	dir := t.TempDir()
	s, _ := open(t, dir)
	fill(t, s, 1, 2)
	fill(t, s, 4, 4) // seq 3 missing
	s.Close()
	_, rec := open(t, dir)
	if rec.State.Seq != 2 || rec.DroppedBytes == 0 {
		t.Errorf("seq=%d dropped=%d", rec.State.Seq, rec.DroppedBytes)
	}
}

func TestSnapshotTrimsLogAndRecovers(t *testing.T) {
	dir := t.TempDir()
	s, rec := open(t, dir)
	fill(t, s, 1, 6)
	st := doc.NewState()
	for i := uint64(1); i <= 6; i++ {
		st.ApplyCommit(commit(i))
	}
	if err := s.Snapshot(st); err != nil {
		t.Fatal(err)
	}
	if s.Size() != headerSize {
		t.Errorf("log not trimmed: %d", s.Size())
	}
	fill(t, s, 7, 8)
	s.Close()
	_ = rec

	_, rec = open(t, dir)
	if marshal(rec.State) != stateAfter(8) {
		t.Error("snapshot + tail differs")
	}
	if len(rec.Tail) != 2 {
		t.Errorf("tail = %d, want 2", len(rec.Tail))
	}
}

// Crash after the snapshot was renamed into place but before the log was
// trimmed: the log still holds records the snapshot already contains.
func TestCrashBetweenSnapshotAndTrim(t *testing.T) {
	dir := t.TempDir()
	s, _ := open(t, dir)
	fill(t, s, 1, 6)
	st := doc.NewState()
	for i := uint64(1); i <= 4; i++ {
		st.ApplyCommit(commit(i))
	}
	if err := s.writeSnapshot(st); err != nil { // no trim
		t.Fatal(err)
	}
	s.Close()
	_, rec := open(t, dir)
	if marshal(rec.State) != stateAfter(6) {
		t.Error("state differs")
	}
	if len(rec.Tail) != 2 || rec.Tail[0].Seq != 5 {
		t.Errorf("tail should hold only seq 5,6: %+v", rec.Tail)
	}
}

func TestUnknownHeaderIsSetAside(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "wal.log"), []byte("this is not a wal"), 0o644)
	s, rec := open(t, dir)
	if rec.State.Seq != 0 || rec.DroppedBytes == 0 {
		t.Error("bad header not handled")
	}
	fill(t, s, 1, 1)
	s.Close()
	_, rec = open(t, dir)
	if rec.State.Seq != 1 {
		t.Error("log unusable after header repair")
	}
}
