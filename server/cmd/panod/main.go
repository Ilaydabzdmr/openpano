// Command panod is the pano-playground server.
package main

import (
	"context"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	"github.com/pano-playground/server/internal/auth"
	"github.com/pano-playground/server/internal/blob"
	"github.com/pano-playground/server/internal/board"
	grpcgate "github.com/pano-playground/server/internal/grpc"
	"github.com/pano-playground/server/internal/replica"
	"github.com/pano-playground/server/internal/vcs"
	"github.com/pano-playground/server/internal/ws"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8787", "listen address (HTTP and WebSocket)")
	grpcAddr := flag.String("grpc-addr", "127.0.0.1:8788", "gRPC listen address; empty turns gRPC off. Calls need a personal token (pano login)")
	data := flag.String("data", "./data", "directory for board data (snapshot + WAL)")
	static := flag.String("static", "", "optional directory of the built web app to serve at /")
	origins := flag.String("origins", "localhost:*,127.0.0.1:*", "comma separated allowed WebSocket origins (host patterns)")
	snapEvery := flag.Int("snapshot-every", 1000, "snapshot and trim the WAL after this many commits")
	replicaOf := flag.String("replica-of", "", "run as a read-only replica of the panod whose gRPC address this is (main branches only; writes are refused)")
	leaderWS := flag.String("leader-ws", "", "replica only: WebSocket URL of the leader, passed on in write refusals")
	ytext := flag.Bool("ytext", false, "rich text for notes: accept Yjs updates (card.yupdate); the server stores and forwards them, it does not merge")
	maxBlob := flag.Int64("max-blob", blob.DefaultMax, "size limit of one uploaded file in bytes (image, audio, video, file cards)")
	openReg := flag.Bool("open-registration", false, "let anyone create an account; off: only the first account (the administrator) and accounts the administrator creates")
	trustProxy := flag.Bool("trust-proxy", false, "behind a reverse proxy: take the client address from X-Forwarded-For and the scheme from X-Forwarded-Proto")
	leaderTokenFile := flag.String("leader-token-file", "", "replica only: file with a personal token of an administrator of the leader (or env PANO_LEADER_TOKEN)")
	limOps := flag.Float64("limit-ops", 200, "operations per second per user (an address gets twice that); 0 turns it off")
	limBlobs := flag.Float64("limit-blobs", 60, "uploads per minute per user; 0 turns it off")
	limKnocks := flag.Float64("limit-knocks", 6, "door knocks per minute per user; 0 turns it off")
	limLogins := flag.Float64("limit-logins", 20, "login attempts per minute per address; 0 turns it off (repeated failures still back off)")
	flag.Parse()

	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
	cfg := board.Config{Dir: *data, SnapshotEvery: *snapEvery, Caps: []string{"vc"}, YText: *ytext && *replicaOf == "", Log: log}

	var follower *replica.Follower
	if *replicaOf != "" {
		opts := []grpc.DialOption{grpc.WithTransportCredentials(insecure.NewCredentials())}
		tok := strings.TrimSpace(os.Getenv("PANO_LEADER_TOKEN"))
		if *leaderTokenFile != "" {
			b, err := os.ReadFile(*leaderTokenFile)
			if err != nil {
				log.Error("cannot read -leader-token-file", "err", err)
				os.Exit(1)
			}
			tok = strings.TrimSpace(string(b))
		}
		if tok == "" {
			log.Warn("no leader token (-leader-token-file or PANO_LEADER_TOKEN): the leader will refuse this replica")
		} else {
			opts = append(opts, grpc.WithPerRPCCredentials(grpcgate.BearerToken(tok, false)))
		}
		conn, err := grpc.NewClient(*replicaOf, opts...)
		if err != nil {
			log.Error("bad -replica-of address", "err", err)
			os.Exit(1)
		}
		defer conn.Close()
		follower = replica.New(conn, log)
		cfg.ReadOnly, cfg.Leader, cfg.LeaderWS = true, *replicaOf, *leaderWS
		cfg.Caps = nil // no version commands on a replica
		cfg.OnOpen = follower.Follow
	}
	hub := board.NewHub(cfg)
	defer hub.Close()
	var svc *vcs.Service
	if follower != nil {
		follower.Publish = hub.PublishVersion // history events of the leader reach this replica's watchers
	}
	if follower == nil {
		svc = vcs.NewService(hub, false)
	} else {
		defer follower.Stop()
		for _, id := range hub.Existing() { // follow what is already on disk; new boards follow on first use
			if _, err := hub.Get(id); err != nil {
				log.Error("cannot open board", "board", id, "err", err)
			}
		}
	}

	lim := auth.DefaultLimits()
	lim.OpsPerSec, lim.BlobsPerMin, lim.KnocksPerMin, lim.LoginsPerMin = *limOps, *limBlobs, *limKnocks, *limLogins
	acc, err := auth.New(auth.Config{
		Dir: *data, OpenRegistration: *openReg, TrustProxy: *trustProxy, Origins: strings.Split(*origins, ","),
		NoCreate: follower != nil, // a replica never gives a board away: whoever shows up first is no owner there
		Limits:   lim, Log: log,
	})
	if err != nil {
		log.Error("cannot open accounts", "err", err)
		os.Exit(1)
	}
	if acc.Store.UserCount() == 0 {
		log.Info("no accounts yet: the first one created (web register screen) becomes the administrator")
	}

	mux := http.NewServeMux()
	acc.Routes(mux)
	mux.Handle("/ws", &ws.Handler{Hub: hub, Svc: svc, Auth: acc, OriginPatterns: strings.Split(*origins, ","), Log: log})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	if follower == nil { // a replica has no write path, so no uploads
		bh := &blob.Handler{Dir: *data, Max: *maxBlob, Origins: strings.Split(*origins, ","), ValidID: board.ValidID, Gate: acc.BlobGate, Log: log}
		mux.Handle("/api/blobs", bh)
		mux.Handle("/api/blobs/", bh)
	}
	if *static != "" {
		mux.Handle("/", http.FileServer(http.Dir(*static)))
	}
	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}

	var gsrv *grpc.Server
	if *grpcAddr != "" {
		lis, err := net.Listen("tcp", *grpcAddr)
		if err != nil {
			log.Error("grpc listen failed", "err", err)
			os.Exit(1)
		}
		gsrv = grpcgate.NewGRPC(&grpcgate.Server{Hub: hub, Svc: svc, Logger: log, Auth: acc})
		go func() {
			if err := gsrv.Serve(lis); err != nil {
				log.Error("grpc stopped", "err", err)
			}
		}()
		log.Info("grpc listening", "addr", *grpcAddr)
	}

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if gsrv != nil {
			stopped := make(chan struct{})
			go func() { gsrv.GracefulStop(); close(stopped) }()
			select {
			case <-stopped:
			case <-time.After(2 * time.Second): // open Subscribe streams never end by themselves
				gsrv.Stop()
			}
		}
		_ = srv.Shutdown(ctx)
	}()
	log.Info("listening", "addr", *addr, "data", *data, "replica_of", *replicaOf)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Error("server stopped", "err", err)
		os.Exit(1)
	}
}
