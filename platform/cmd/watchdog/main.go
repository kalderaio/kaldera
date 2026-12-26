// Command watchdog runs on a machine that is not part of Kaldera, checks from there that Kaldera still works, and
// tells people directly when it does not. docs/operations/watchdog.md describes the configuration.
//
//	watchdog [-config FILE] run      watch until stopped (the default)
//	watchdog [-config FILE] check    look once, print what was found, send nothing; exit code 1 when something is wrong
//	watchdog [-config FILE] test     send a test message to everyone in "notify"
//
// Environment:
//
//	STATE_DIRECTORY   where it remembers what it has already told; systemd sets it. Without it, only in memory
//	LOG_FORMAT=json   JSON log lines
//	any name the configuration refers to as ${NAME}
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/watchdog"
)

func main() {
	path := flag.String("config", "/etc/kaldera/watchdog.json", "configuration file")
	flag.Parse()
	if os.Getenv("LOG_FORMAT") == "json" {
		slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	}
	cfg, err := watchdog.Load(*path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	say := func(s string) { fmt.Println(s) }
	good := true
	switch flag.Arg(0) {
	case "", "run":
		good = run(ctx, cfg)
	case "check":
		good = watchdog.New(cfg, "").Check(ctx, say)
	case "test":
		good = watchdog.New(cfg, "").Test(ctx, say)
	default:
		flag.Usage()
		os.Exit(2)
	}
	if !good {
		os.Exit(1)
	}
}

func run(ctx context.Context, cfg *watchdog.Config) bool {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w := watchdog.New(cfg, os.Getenv("STATE_DIRECTORY"))
	var broken atomic.Bool
	if cfg.Listen != "" {
		l, err := net.Listen("tcp", cfg.Listen)
		if err != nil {
			slog.Error("listen", "err", err)
			return false
		}
		srv := &http.Server{Handler: w.Handler(), ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
		defer srv.Close()
		go func() {
			if err := srv.Serve(l); !errors.Is(err, http.ErrServerClosed) {
				slog.Error("serve", "err", err)
				broken.Store(true)
				cancel()
			}
		}()
	}
	slog.Info("watching", "name", cfg.Name, "checks", len(cfg.Checks), "every", time.Duration(cfg.Every).String())
	systemd("READY=1")
	w.Run(ctx, func() { systemd("WATCHDOG=1") })
	return !broken.Load()
}

// systemd restarts the watchdog when these messages stop (WatchdogSec in the unit).
func systemd(message string) {
	addr := os.Getenv("NOTIFY_SOCKET")
	if addr == "" {
		return
	}
	c, err := net.Dial("unixgram", addr)
	if err != nil {
		slog.Warn("systemd not told", "err", err)
		return
	}
	defer c.Close()
	_, _ = c.Write([]byte(message))
}
