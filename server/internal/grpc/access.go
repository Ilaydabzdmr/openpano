package grpcgate

import (
	"context"
	"net"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"

	"github.com/pano-playground/server/internal/auth"
)

// recheck is how often a running stream looks again at whether its caller may still be on the board.
func (s *Server) recheck() time.Duration {
	if s.Recheck > 0 {
		return s.Recheck
	}
	return 5 * time.Second
}

type callerKey struct{}

type caller struct {
	user *auth.User
	ip   string
}

func callerOf(ctx context.Context) *caller {
	c, _ := ctx.Value(callerKey{}).(*caller)
	return c
}

// identify turns the "authorization: Bearer <token>" metadata into a caller. No header: anonymous
// (every board call then answers UNAUTHENTICATED). A wrong token fails at once.
func (s *Server) identify(ctx context.Context) (context.Context, error) {
	c := &caller{}
	if p, ok := peer.FromContext(ctx); ok {
		c.ip, _, _ = net.SplitHostPort(p.Addr.String())
	}
	if md, ok := metadata.FromIncomingContext(ctx); ok {
		if v := md.Get("authorization"); len(v) > 0 {
			if c.user = s.Auth.Bearer(v[0]); c.user == nil {
				return ctx, status.Error(codes.Unauthenticated, "bad token")
			}
		}
	}
	return context.WithValue(ctx, callerKey{}, c), nil
}

func (s *Server) unaryAuth(ctx context.Context, req any, _ *grpc.UnaryServerInfo, h grpc.UnaryHandler) (any, error) {
	ctx, err := s.identify(ctx)
	if err != nil {
		return nil, err
	}
	return h(ctx, req)
}

type ctxStream struct {
	grpc.ServerStream
	ctx context.Context
}

func (c ctxStream) Context() context.Context { return c.ctx }

func (s *Server) streamAuth(srv any, ss grpc.ServerStream, _ *grpc.StreamServerInfo, h grpc.StreamHandler) error {
	ctx, err := s.identify(ss.Context())
	if err != nil {
		return err
	}
	return h(srv, ctxStream{ss, ctx})
}

// authorize says whether the caller may use the board. create is true only where the call may bring a
// board into being (and so make its caller the owner). With no Auth configured everything is open.
func (s *Server) authorize(ctx context.Context, boardID string, create bool) error {
	if s.Auth == nil {
		return nil
	}
	c := callerOf(ctx)
	if c == nil || c.user == nil {
		return status.Error(codes.Unauthenticated, "login required: send a token as 'authorization: Bearer ...'")
	}
	if !s.Auth.Access.Resolve(boardID, c.user, create).CanEnter() {
		return status.Error(codes.PermissionDenied, "no access to this board: ask the owner to let you in (the web door), or to add you as a member")
	}
	return nil
}

// hold authorizes a long call and keeps watching: the returned context ends when the caller's access does.
// The caller must call release.
func (s *Server) hold(parent context.Context, boardID string, create bool) (ctx context.Context, release func(), err error) {
	if err := s.authorize(parent, boardID, create); err != nil {
		return nil, nil, err
	}
	if s.Auth == nil {
		return parent, func() {}, nil
	}
	c := callerOf(parent)
	ctx, cancel := context.WithCancel(parent)
	detach := s.Auth.Access.Attach(boardID, c.user.ID)
	go func() {
		t := time.NewTicker(s.recheck())
		defer t.Stop()
		for {
			select {
			case <-t.C:
				if !s.Auth.Access.Resolve(boardID, c.user, false).CanEnter() {
					cancel()
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	return ctx, func() { detach(); cancel() }, nil
}

// allowOps charges n ops to the caller; false when over the rate limit.
func (s *Server) allowOps(ctx context.Context, n int) error {
	if s.Auth == nil {
		return nil
	}
	c := callerOf(ctx)
	if ok, wait := s.Auth.AllowOps(c.user, c.ip, max(1, n)); !ok {
		return status.Errorf(codes.ResourceExhausted, "rate limit: retry in %s", wait.Round(100*time.Millisecond))
	}
	return nil
}

// BearerToken is the client side: per-RPC credentials that send a personal token. Set secure when the
// connection uses TLS (without it, grpc only sends credentials on secure connections).
func BearerToken(token string, secure bool) bearer { return bearer{token, secure} }

type bearer struct {
	token  string
	secure bool
}

func (b bearer) GetRequestMetadata(context.Context, ...string) (map[string]string, error) {
	return map[string]string{"authorization": "Bearer " + b.token}, nil
}

func (b bearer) RequireTransportSecurity() bool { return b.secure }
