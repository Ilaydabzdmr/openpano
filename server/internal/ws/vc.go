package ws

import (
	"encoding/json"
	"errors"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/vcs"
)

// vcArgs is the union of every argument a version command takes.
type vcArgs struct {
	Message  string `json:"message"`
	Expect   string `json:"expect"`
	Ref      string `json:"ref"`
	Limit    int    `json:"limit"`
	From     string `json:"from"`
	To       string `json:"to"`
	Name     string `json:"name"`
	Strategy string `json:"strategy"`
}

type vcReply struct {
	T      string `json:"t"`
	RID    string `json:"rid"`
	Data   any    `json:"data,omitempty"`
	Code   string `json:"code,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// runVC executes one version command of a connection on branch of boardID and
// returns the frame to send back. It never panics on bad input.
func (h *Handler) runVC(boardID, branch, author string, m inbound) vcReply {
	rep := vcReply{T: "vc.ok", RID: m.RID}
	fail := func(err error) vcReply {
		e := vcs.AsError(err)
		return vcReply{T: "vc.err", RID: m.RID, Code: e.Code, Reason: e.Msg}
	}
	if h.Svc == nil {
		return fail(&vcs.Error{Code: "unsupported", Msg: "version control is not enabled on this server"})
	}
	var a vcArgs
	if len(m.Args) > 0 {
		if err := json.Unmarshal(m.Args, &a); err != nil {
			return fail(&vcs.Error{Code: "bad_request", Msg: "args are not valid: " + err.Error()})
		}
	}
	var data any
	var err error
	switch m.Cmd {
	case "commit":
		data, err = h.Svc.Commit(boardID, branch, author, a.Message, a.Expect)
	case "log":
		ref := a.Ref
		if ref == "" {
			ref = branch
		}
		limit := a.Limit
		if limit <= 0 || limit > 200 {
			limit = 50
		}
		data, err = h.Svc.Log(boardID, ref, limit)
	case "diff":
		data, err = h.Svc.Diff(boardID, branch, a.From, a.To)
	case "revert":
		data, err = h.Svc.Revert(boardID, branch, a.To, author, a.Message)
	case "branch.create":
		data, err = h.Svc.CreateBranch(boardID, a.Name, a.From, author)
	case "branch.list":
		data, err = h.Svc.Branches(boardID)
	case "merge":
		data, err = h.Svc.Merge(boardID, branch, a.From, a.Strategy, author, a.Message)
	default:
		return fail(&vcs.Error{Code: "bad_request", Msg: "unknown command " + m.Cmd})
	}
	if err != nil {
		return fail(err)
	}
	rep.Data = data
	return rep
}

func isNoBranch(err error) bool { return errors.Is(err, board.ErrNoBranch) }
