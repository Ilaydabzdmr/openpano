// Command pano is the command line client of panod's gRPC door.
//
//	pano watch  <board> [--branch b] [--since n] [-n count]
//	pano apply  [--board id] <op.json>
//	pano export <board> > file
//	pano import <board> < file
//	pano log    <board> [--ref r] [-n limit]
//	pano commit <board> [-m message]
//	pano revert <board> <commit-or-branch> [-m message]
//	pano branch <board> [<name>]   pano merge <board> <from>   pano login -u <user>   pano logout
//
// Output is for people; --json prints machine readable JSON instead.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

const usage = `pano - command line client for panod (gRPC)

usage: pano [--addr host:port] [--json] <command> [args]

  watch  <board> [--branch b] [--since n] [-n count]   follow commits live
  apply  [--board id] [--branch b] <op.json>          send one transaction
  export <board> > file                                 write the board as JSON
  import <board> < file                                 merge an export into the board
  log    <board> [--ref r] [-n limit]                  version history
  commit <board> [-m message] [--branch b]            record a version
  revert <board> <commit|branch> [-m message]         make the board look like that version
  branch <board> [<name> [--from ref]]                list branches, or make one
  merge  <board> <from> [--into b] [--strategy s] [--pick kind/id/field=ours|theirs]
                                                       merge a branch; without --strategy conflicts are only reported
  login  [--http URL] -u <user>                        get a personal token (password: $PANO_PASSWORD or stdin)
  logout                                               revoke and forget the token

--addr defaults to $PANO_ADDR or 127.0.0.1:8788. The token comes from $PANO_TOKEN or the file
pano login wrote (~/.config/pano/token, mode 0600).
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

// app is what every command shares.
type app struct {
	ctx    context.Context
	conn   *grpc.ClientConn
	in     io.Reader
	out    io.Writer
	err    io.Writer
	json   bool
	author string
	addr   string
}

func run(ctx context.Context, args []string, in io.Reader, out, errw io.Writer) int {
	global := flag.NewFlagSet("pano", flag.ContinueOnError)
	global.SetOutput(io.Discard)
	addr := global.String("addr", firstNonEmpty(os.Getenv("PANO_ADDR"), "127.0.0.1:8788"), "")
	asJSON := global.Bool("json", false, "")
	author := global.String("author", firstNonEmpty(os.Getenv("PANO_AUTHOR"), os.Getenv("USER"), "cli"), "")
	// global flags come before the command; the rest belongs to the command
	if err := global.Parse(args); err != nil || global.NArg() == 0 {
		fmt.Fprint(errw, usage)
		if err != nil {
			fmt.Fprintln(errw, "error:", err)
		}
		return 2
	}
	cmd, rest := global.Arg(0), global.Args()[1:]
	if cmd == "help" || cmd == "-h" || cmd == "--help" {
		fmt.Fprint(out, usage)
		return 0
	}
	dopts := append([]grpc.DialOption{grpc.WithTransportCredentials(insecure.NewCredentials())}, dialCreds()...)
	conn, err := grpc.NewClient(*addr, dopts...)
	if err != nil {
		fmt.Fprintln(errw, "error:", err)
		return 1
	}
	defer conn.Close()
	a := &app{ctx: ctx, conn: conn, in: in, out: out, err: errw, json: *asJSON, author: *author, addr: *addr}

	cmds := map[string]func([]string) error{
		"watch": a.watch, "apply": a.apply, "export": a.export, "import": a.importCmd,
		"log": a.log, "commit": a.commit, "revert": a.revert,
		"login": a.login, "logout": a.logout, "branch": a.branch, "merge": a.merge,
	}
	f, ok := cmds[cmd]
	if !ok {
		fmt.Fprintf(errw, "unknown command %q\n\n%s", cmd, usage)
		return 2
	}
	if err := f(rest); err != nil {
		if e, ok := err.(usageError); ok {
			fmt.Fprintln(errw, "error:", string(e))
			return 2
		}
		fmt.Fprintln(errw, "error:", cleanErr(err))
		return 1
	}
	return 0
}

type usageError string

func (e usageError) Error() string { return string(e) }

func firstNonEmpty(s ...string) string {
	for _, x := range s {
		if x != "" {
			return x
		}
	}
	return ""
}

// parse is flag parsing that accepts flags before and after positional
// arguments (pano watch room --branch x), which the standard flag package does not.
func parse(fs *flag.FlagSet, args []string) ([]string, error) {
	fs.SetOutput(io.Discard)
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, usageError(err.Error())
		}
		if fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

func cleanErr(err error) error {
	s := err.Error()
	if i := strings.Index(s, "desc = "); strings.HasPrefix(s, "rpc error") && i >= 0 {
		return fmt.Errorf("%s", s[i+len("desc = "):])
	}
	return err
}

func contextWithCancel(a *app) (context.Context, context.CancelFunc) {
	return context.WithCancel(a.ctx)
}
