package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/grpc"

	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/grpc/pb"
)

// saved is what `pano login` keeps: the personal token and where it came from.
type saved struct {
	Addr    string `json:"addr"` // gRPC address the login was made for
	HTTP    string `json:"http"` // the web address that issued the token
	TokenID string `json:"id"`
	Token   string `json:"token"`
}

func tokenPath() string {
	dir := os.Getenv("XDG_CONFIG_HOME")
	if dir == "" {
		home, _ := os.UserHomeDir()
		dir = filepath.Join(home, ".config")
	}
	return filepath.Join(dir, "pano", "token")
}

func loadSaved() *saved {
	b, err := os.ReadFile(tokenPath())
	if err != nil {
		return nil
	}
	var s saved
	if json.Unmarshal(b, &s) != nil || s.Token == "" {
		return nil
	}
	return &s
}

// dialCreds picks the token: $PANO_TOKEN, else the one `pano login` saved.
func dialCreds() []grpc.DialOption {
	tok := strings.TrimSpace(os.Getenv("PANO_TOKEN"))
	if tok == "" {
		if s := loadSaved(); s != nil {
			tok = s.Token
		}
	}
	if tok == "" {
		return nil
	}
	return []grpc.DialOption{grpc.WithPerRPCCredentials(grpcgate.BearerToken(tok, false))}
}

func readPassword(a *app) (string, error) {
	if p := os.Getenv("PANO_PASSWORD"); p != "" {
		return p, nil
	}
	fmt.Fprint(a.err, "password: ")
	if a.in == os.Stdin { // best effort: no echo on a terminal
		off := exec.Command("stty", "-echo")
		off.Stdin = os.Stdin
		if off.Run() == nil {
			defer func() {
				on := exec.Command("stty", "echo")
				on.Stdin = os.Stdin
				_ = on.Run()
				fmt.Fprintln(a.err)
			}()
		}
	}
	line, err := bufio.NewReader(a.in).ReadString('\n')
	if err != nil && line == "" {
		return "", errors.New("no password given")
	}
	return strings.TrimRight(line, "\r\n"), nil
}

// login trades username and password for a personal token and keeps it (mode 0600).
func (a *app) login(args []string) error {
	fs := flag.NewFlagSet("login", flag.ContinueOnError)
	httpURL := fs.String("http", firstNonEmpty(os.Getenv("PANO_HTTP"), "http://127.0.0.1:8787"), "web address of panod")
	user := fs.String("u", os.Getenv("PANO_USER"), "username")
	name := fs.String("name", "pano cli", "label for the token")
	if _, err := parse(fs, args); err != nil {
		return err
	}
	if *user == "" {
		return usageError("usage: pano login [--http URL] -u <username>   (password from $PANO_PASSWORD or stdin)")
	}
	pw, err := readPassword(a)
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"username": *user, "password": pw, "name": *name})
	ctx, cancel := contextWithCancel(a)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(*httpURL, "/")+"/api/auth/token", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 20 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var out struct {
		ID    string `json:"id"`
		Token string `json:"token"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out)
	if resp.StatusCode != http.StatusOK || out.Token == "" {
		return fmt.Errorf("login failed: %s", firstNonEmpty(out.Error, resp.Status))
	}
	p := tokenPath()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	b, _ := json.Marshal(saved{Addr: a.addr, HTTP: *httpURL, TokenID: out.ID, Token: out.Token})
	if err := os.WriteFile(p, b, 0o600); err != nil {
		return err
	}
	fmt.Fprintf(a.out, "logged in as %s (token kept in %s)\n", *user, p)
	return nil
}

// logout revokes the saved token on the server (best effort) and deletes it here.
func (a *app) logout(args []string) error {
	s := loadSaved()
	if s == nil {
		fmt.Fprintln(a.out, "not logged in")
		return nil
	}
	if s.HTTP != "" && s.TokenID != "" {
		req, _ := http.NewRequest("DELETE", strings.TrimRight(s.HTTP, "/")+"/api/auth/tokens/"+s.TokenID, nil)
		req.Header.Set("Authorization", "Bearer "+s.Token)
		if resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req); err == nil {
			resp.Body.Close()
		}
	}
	if err := os.Remove(tokenPath()); err != nil && !os.IsNotExist(err) {
		return err
	}
	fmt.Fprintln(a.out, "logged out")
	return nil
}

// branch lists branches, or makes one: pano branch <board> [<name> [--from ref]].
func (a *app) branch(args []string) error {
	fs := flag.NewFlagSet("branch", flag.ContinueOnError)
	from := fs.String("from", "", "branch or commit to start from (default main)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) < 1 || len(pos) > 2 {
		return usageError("usage: pano branch <board> [<name> [--from ref]]")
	}
	if len(pos) == 2 {
		b, err := a.version().CreateBranch(a.ctx, &pb.CreateBranchRequest{Board: pos[0], Name: pos[1], From: *from, Author: a.author})
		if err != nil {
			return err
		}
		if a.json {
			return a.printJSON(map[string]string{"name": b.Name, "head": b.Head})
		}
		fmt.Fprintf(a.out, "branch %s at %s\n", b.Name, short(b.Head))
		return nil
	}
	rep, err := a.version().ListBranches(a.ctx, &pb.ListBranchesRequest{Board: pos[0]})
	if err != nil {
		return err
	}
	if a.json {
		out := []map[string]string{}
		for _, b := range rep.Branches {
			out = append(out, map[string]string{"name": b.Name, "head": b.Head})
		}
		return a.printJSON(out)
	}
	for _, b := range rep.Branches {
		fmt.Fprintf(a.out, "%-20s %s\n", b.Name, short(b.Head))
	}
	return nil
}

type picks []*pb.Pick

func (p *picks) String() string { return "" }

// Set reads kind/id[/field]=ours|theirs.
func (p *picks) Set(v string) error {
	where, side, ok := strings.Cut(v, "=")
	parts := strings.SplitN(where, "/", 3)
	if !ok || len(parts) < 2 || (side != "ours" && side != "theirs") {
		return errors.New("--pick wants kind/id[/field]=ours|theirs, for example card/c1/text=theirs")
	}
	pk := &pb.Pick{Kind: parts[0], Id: parts[1], Side: side}
	if len(parts) == 3 {
		pk.Field = parts[2]
	}
	*p = append(*p, pk)
	return nil
}

// merge: pano merge <board> <from> [--into b] [--strategy ours|theirs|lww] [--pick ...].
func (a *app) merge(args []string) error {
	fs := flag.NewFlagSet("merge", flag.ContinueOnError)
	into := fs.String("into", "", "branch to merge into (default main)")
	strategy := fs.String("strategy", "", "ours | theirs | lww; without it conflicts are reported and nothing is applied")
	msg := fs.String("m", "", "message")
	var pk picks
	fs.Var(&pk, "pick", "answer one reported conflict: kind/id[/field]=ours|theirs (repeatable)")
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 2 {
		return usageError("usage: pano merge <board> <from-branch> [--into b] [--strategy s] [--pick kind/id/field=ours|theirs]")
	}
	r, err := a.version().Merge(a.ctx, &pb.MergeRequest{Board: pos[0], From: pos[1], Into: *into, Strategy: *strategy, Author: a.author, Message: *msg, Picks: pk})
	if err != nil {
		return err
	}
	if a.json {
		cs := []map[string]string{}
		for _, c := range r.Conflicts {
			cs = append(cs, map[string]string{"kind": c.Kind, "id": c.Id, "field": c.Field, "resolved": c.Resolved})
		}
		return a.printJSON(map[string]any{"merged": r.Merged, "upToDate": r.UpToDate, "ops": r.Ops, "conflicts": cs})
	}
	switch {
	case r.UpToDate:
		fmt.Fprintln(a.out, "already up to date")
	case r.Merged:
		fmt.Fprintf(a.out, "merged %s: %d changes\n", pos[1], r.Ops)
	default:
		fmt.Fprintf(a.out, "%d conflicts, nothing applied. Answer each with --pick kind/id/field=ours|theirs:\n", len(r.Conflicts))
	}
	for _, c := range r.Conflicts {
		fmt.Fprintf(a.out, "  %s/%s/%s  ours=%s theirs=%s\n", c.Kind, c.Id, c.Field, c.Ours, c.Theirs)
	}
	return nil
}
