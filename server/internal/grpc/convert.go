package grpcgate

import (
	"encoding/json"

	"github.com/pano-playground/server/internal/doc"
	"github.com/pano-playground/server/internal/grpc/pb"
)

// This file only renames: doc types <-> protobuf messages. No rules live here.

func stampToPB(s doc.Stamp) *pb.Stamp {
	return &pb.Stamp{Wall: s.Wall, Counter: s.Counter, Client: s.Client}
}

func stampFromPB(s *pb.Stamp) doc.Stamp {
	if s == nil {
		return doc.Stamp{}
	}
	return doc.Stamp{Wall: s.Wall, Counter: s.Counter, Client: s.Client}
}

func stampPtrToPB(s *doc.Stamp) *pb.Stamp {
	if s == nil {
		return nil
	}
	return stampToPB(*s)
}

func stampPtrFromPB(s *pb.Stamp) *doc.Stamp {
	if s == nil {
		return nil
	}
	v := stampFromPB(s)
	return &v
}

// OpToPB converts one op.
func OpToPB(o doc.Op) *pb.Op {
	out := &pb.Op{Type: o.Type, Id: o.ID, Stamp: stampToPB(o.Stamp), Kind: o.Kind, From: o.From, To: o.To}
	if len(o.Fields) > 0 {
		out.Fields = make(map[string][]byte, len(o.Fields))
		for k, v := range o.Fields {
			out.Fields[k] = v
		}
	}
	return out
}

// OpFromPB converts one op back.
func OpFromPB(o *pb.Op) doc.Op {
	out := doc.Op{Type: o.GetType(), ID: o.GetId(), Stamp: stampFromPB(o.GetStamp()), Kind: o.GetKind(), From: o.GetFrom(), To: o.GetTo()}
	if len(o.GetFields()) > 0 {
		out.Fields = make(map[string]json.RawMessage, len(o.Fields))
		for k, v := range o.Fields {
			out.Fields[k] = json.RawMessage(v)
		}
	}
	return out
}

// OpsFromPB converts a list of ops.
func OpsFromPB(in []*pb.Op) []doc.Op {
	out := make([]doc.Op, len(in))
	for i, o := range in {
		out[i] = OpFromPB(o)
	}
	return out
}

// OpsToPB converts a list of ops.
func OpsToPB(in []doc.Op) []*pb.Op {
	out := make([]*pb.Op, len(in))
	for i, o := range in {
		out[i] = OpToPB(o)
	}
	return out
}

// CommitToPB converts a commit.
func CommitToPB(c doc.Commit) *pb.Commit {
	return &pb.Commit{Seq: c.Seq, Client: c.Client, Cs: c.CS, At: c.At, Ops: OpsToPB(c.Ops)}
}

// CommitFromPB converts a commit back.
func CommitFromPB(c *pb.Commit) doc.Commit {
	return doc.Commit{Seq: c.GetSeq(), Client: c.GetClient(), CS: c.GetCs(), At: c.GetAt(), Ops: OpsFromPB(c.GetOps())}
}

func fieldsToPB(in map[string]doc.Field) map[string]*pb.Field {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]*pb.Field, len(in))
	for k, f := range in {
		out[k] = &pb.Field{Value: f.Value, Stamp: stampToPB(f.Stamp)}
	}
	return out
}

func fieldsFromPB(in map[string]*pb.Field) map[string]doc.Field {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]doc.Field, len(in))
	for k, f := range in {
		out[k] = doc.Field{Value: json.RawMessage(f.GetValue()), Stamp: stampFromPB(f.GetStamp())}
	}
	return out
}

func yToPB(in map[string][][]byte) map[string]*pb.YUpdates {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]*pb.YUpdates, len(in))
	for k, l := range in {
		out[k] = &pb.YUpdates{Updates: l}
	}
	return out
}

func yFromPB(in map[string]*pb.YUpdates) map[string][][]byte {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string][][]byte, len(in))
	for k, l := range in {
		out[k] = l.GetUpdates()
	}
	return out
}

// SnapshotToPB converts a whole state.
func SnapshotToPB(st *doc.State) *pb.Snapshot {
	out := &pb.Snapshot{Seq: st.Seq, Cards: map[string]*pb.Card{}, Edges: map[string]*pb.Edge{}, Clients: map[string]*pb.Mark{}}
	for id, c := range st.Cards {
		out.Cards[id] = &pb.Card{Id: c.ID, Kind: c.Kind, Created: stampToPB(c.Created), Fields: fieldsToPB(c.Fields),
			Deleted: stampPtrToPB(c.Deleted), Revived: stampPtrToPB(c.Revived), Y: yToPB(c.Y)}
	}
	for id, e := range st.Edges {
		out.Edges[id] = &pb.Edge{Id: e.ID, From: e.From, To: e.To, Created: stampToPB(e.Created), Fields: fieldsToPB(e.Fields),
			Deleted: stampPtrToPB(e.Deleted), Revived: stampPtrToPB(e.Revived)}
	}
	for id, m := range st.Clients {
		out.Clients[id] = &pb.Mark{Cs: m.CS, Seq: m.Seq, At: m.At}
	}
	return out
}

// SnapshotFromPB converts a snapshot back into a state.
func SnapshotFromPB(s *pb.Snapshot) *doc.State {
	st := doc.NewState()
	st.Seq = s.GetSeq()
	for id, c := range s.GetCards() {
		st.Cards[id] = &doc.Card{ID: c.GetId(), Kind: c.GetKind(), Created: stampFromPB(c.GetCreated()), Fields: fieldsFromPB(c.GetFields()),
			Deleted: stampPtrFromPB(c.GetDeleted()), Revived: stampPtrFromPB(c.GetRevived()), Y: yFromPB(c.GetY())}
	}
	for id, e := range s.GetEdges() {
		st.Edges[id] = &doc.Edge{ID: e.GetId(), From: e.GetFrom(), To: e.GetTo(), Created: stampFromPB(e.GetCreated()), Fields: fieldsFromPB(e.GetFields()),
			Deleted: stampPtrFromPB(e.GetDeleted()), Revived: stampPtrFromPB(e.GetRevived())}
	}
	for id, m := range s.GetClients() {
		st.Clients[id] = doc.Mark{CS: m.GetCs(), Seq: m.GetSeq(), At: m.GetAt()}
	}
	return st
}
