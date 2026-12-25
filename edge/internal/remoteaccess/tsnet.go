package remoteaccess

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"

	"tailscale.com/envknob"
	"tailscale.com/logtail"
	"tailscale.com/tsnet"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

var noUploads sync.Once

// StartTsnet joins the private network as an ephemeral node with the Tailscale library, in userspace and without
// privileges. The library's own logs go to slog at debug, never to Tailscale's log servers.
func StartTsnet(ctx context.Context, j wire.RemoteAccessJoin, dir string) (Node, error) {
	noUploads.Do(func() {
		envknob.SetNoLogsNoSupport()
		logtail.Disable()
	})
	logf := func(format string, args ...any) {
		msg := fmt.Sprintf(format, args...)
		if j.AuthKey != "" {
			msg = strings.ReplaceAll(msg, j.AuthKey, "[redacted]")
		}
		slog.Debug(msg, "component", "tsnet")
	}
	s := &tsnet.Server{
		Dir:        dir,
		Hostname:   j.Hostname,
		ControlURL: j.LoginServer,
		AuthKey:    j.AuthKey,
		Ephemeral:  true,
		Logf:       logf,
		UserLogf:   logf,
	}
	if _, err := s.Up(ctx); err != nil {
		s.Close()
		return nil, err
	}
	return tsNode{s}, nil
}

type tsNode struct{ s *tsnet.Server }

func (n tsNode) Listen(network, addr string) (net.Listener, error) { return n.s.Listen(network, addr) }

// Close logs the node out first, so the control server removes it at once rather than when it notices.
func (n tsNode) Close() error {
	if lc, err := n.s.LocalClient(); err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := lc.Logout(ctx); err != nil {
			slog.Debug("remote access: logout", "err", err)
		}
		cancel()
	}
	return n.s.Close()
}
