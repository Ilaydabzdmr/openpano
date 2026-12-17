// Command panod is the pano-playground server.
package main

import (
	"context"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/pano-playground/server/internal/board"
	"github.com/pano-playground/server/internal/vcs"
	"github.com/pano-playground/server/internal/ws"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8787", "listen address")
	data := flag.String("data", "./data", "directory for board data (snapshot + WAL)")
	static := flag.String("static", "", "optional directory of the built web app to serve at /")
	origins := flag.String("origins", "localhost:*,127.0.0.1:*", "comma separated allowed WebSocket origins (host patterns)")
	snapEvery := flag.Int("snapshot-every", 1000, "snapshot and trim the WAL after this many commits")
	flag.Parse()

	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
	hub := board.NewHub(board.Config{Dir: *data, SnapshotEvery: *snapEvery, Caps: []string{"vc"}, Log: log})
	defer hub.Close()

	mux := http.NewServeMux()
	mux.Handle("/ws", &ws.Handler{Hub: hub, Svc: vcs.NewService(hub, false), OriginPatterns: strings.Split(*origins, ","), Log: log})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	if *static != "" {
		mux.Handle("/", http.FileServer(http.Dir(*static)))
	}

	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	log.Info("listening", "addr", *addr, "data", *data)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Error("server stopped", "err", err)
		os.Exit(1)
	}
}
