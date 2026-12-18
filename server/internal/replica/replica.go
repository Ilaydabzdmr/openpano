// Package replica keeps read-only copies of boards in step with a leader.
//
// A Follower runs one goroutine per board. It subscribes to the leader's
// Board.Subscribe stream with the seq the local copy already has and feeds
// what arrives into the local board actor (Replicate / Reset). The local board
// never decides a sequence number and refuses every write, so the one-writer
// rule per board is untouched: the leader is the only writer, replicas only
// scale reads. If the stream breaks the follower reconnects and continues
// from its own seq.
package replica

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"google.golang.org/grpc"

	"github.com/pano-playground/server/internal/board"
	panogrpc "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/grpc/pb"
)

// Follower feeds local read-only boards from a leader.
type Follower struct {
	Client pb.BoardClient
	Log    *slog.Logger

	// Publish gets every history event the leader announces (a commit, merge,
	// revert or new branch there), so watchers of the replica hear it too. Set
	// it before Follow; nil means the replica does not forward events.
	Publish func(board.VersionEvent)

	// MaxBackoff caps the wait between reconnect attempts (default 3s).
	MaxBackoff time.Duration

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	mu     sync.Mutex
	active map[string]bool
}

// New makes a follower that talks to the leader over conn.
func New(conn grpc.ClientConnInterface, log *slog.Logger) *Follower {
	ctx, cancel := context.WithCancel(context.Background())
	return &Follower{Client: pb.NewBoardClient(conn), Log: log, ctx: ctx, cancel: cancel, active: map[string]bool{}}
}

// Follow starts following the leader's board id into b. Calling it again for
// the same id does nothing. It never blocks.
func (f *Follower) Follow(id string, b *board.Board) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.active[id] || f.ctx.Err() != nil {
		return
	}
	f.active[id] = true
	f.wg.Add(1)
	go func() {
		defer f.wg.Done()
		f.run(id, b)
	}()
	if f.Publish != nil {
		f.wg.Add(1)
		go func() {
			defer f.wg.Done()
			f.watch(id)
		}()
	}
}

// watch forwards the leader's history events of one board. After a break it
// publishes a "resync" so watchers reload what they may have missed.
func (f *Follower) watch(id string) {
	wait := 100 * time.Millisecond
	for f.ctx.Err() == nil {
		stream, err := f.Client.Watch(f.ctx, &pb.WatchRequest{Board: id})
		if err == nil {
			f.Publish(board.VersionEvent{Board: id, Kind: board.EvResync}) // (re)connected: anything may have happened
			for {
				ev, rerr := stream.Recv()
				if rerr != nil {
					err = rerr
					break
				}
				wait = 100 * time.Millisecond
				f.Publish(panogrpc.VersionEventFromPB(ev))
			}
		}
		if f.ctx.Err() != nil {
			return
		}
		f.Log.Debug("replica watch ended, will reconnect", "board", id, "err", err)
		select {
		case <-time.After(wait):
		case <-f.ctx.Done():
			return
		}
		if wait *= 2; wait > 3*time.Second {
			wait = 3 * time.Second
		}
	}
}

// Stop ends every follower goroutine and waits for them.
func (f *Follower) Stop() {
	f.cancel()
	f.wg.Wait()
}

func (f *Follower) run(id string, b *board.Board) {
	maxWait := f.MaxBackoff
	if maxWait <= 0 {
		maxWait = 3 * time.Second
	}
	wait := 100 * time.Millisecond
	for f.ctx.Err() == nil {
		progressed, err := f.session(id, b)
		if f.ctx.Err() != nil {
			return
		}
		f.Log.Warn("replica stream ended, will reconnect", "board", id, "err", err)
		if progressed {
			wait = 100 * time.Millisecond
		}
		select {
		case <-time.After(wait):
		case <-f.ctx.Done():
			return
		}
		if wait *= 2; wait > maxWait {
			wait = maxWait
		}
	}
}

// session is one Subscribe stream. It reports whether anything arrived.
func (f *Follower) session(id string, b *board.Board) (bool, error) {
	ctx, cancel := context.WithCancel(f.ctx)
	defer cancel()
	stream, err := f.Client.Subscribe(ctx, &pb.SubscribeRequest{Board: id, Since: b.Seq()})
	if err != nil {
		return false, err
	}
	progressed := false
	for {
		u, err := stream.Recv()
		if err != nil {
			return progressed, err
		}
		progressed = true
		switch k := u.Kind.(type) {
		case *pb.Update_Snapshot:
			if err := b.Reset(panogrpc.SnapshotFromPB(k.Snapshot)); err != nil {
				return progressed, err
			}
		case *pb.Update_Commit:
			if err := b.Replicate(panogrpc.CommitFromPB(k.Commit)); err != nil {
				return progressed, err // a gap ends the session too: resubscribe from our own seq
			}
		case *pb.Update_Synced:
			// caught up; nothing to do, commits keep coming
		}
	}
}
