package logship

import (
	"bytes"
	"context"
	"log/slog"
)

// Handler sends the agent's own records to the shipper as logfmt lines, besides handing them to base unchanged.
// Records below base's level are still built when the shipper wants them, during full logs at debug.
func (s *Shipper) Handler(base slog.Handler) slog.Handler {
	w := &agentLines{s: s}
	ship := slog.NewTextHandler(w, &slog.HandlerOptions{Level: slog.LevelDebug, ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
		if len(groups) == 0 && a.Key == slog.TimeKey {
			return slog.Attr{}
		}
		return a
	}})
	return &tee{base: base, ship: ship, s: s}
}

type tee struct {
	base, ship slog.Handler
	s          *Shipper
}

func levelName(l slog.Level) string {
	switch {
	case l >= slog.LevelError:
		return Error
	case l >= slog.LevelWarn:
		return Warn
	case l >= slog.LevelInfo:
		return Info
	}
	return Debug
}

func (t *tee) Enabled(ctx context.Context, l slog.Level) bool {
	return t.base.Enabled(ctx, l) || t.s.Wants(levelName(l))
}

func (t *tee) Handle(ctx context.Context, r slog.Record) error {
	var err error
	if t.base.Enabled(ctx, r.Level) {
		err = t.base.Handle(ctx, r)
	}
	if t.s.Wants(levelName(r.Level)) {
		_ = t.ship.Handle(ctx, r)
	}
	return err
}

func (t *tee) WithAttrs(as []slog.Attr) slog.Handler {
	return &tee{base: t.base.WithAttrs(as), ship: t.ship.WithAttrs(as), s: t.s}
}

func (t *tee) WithGroup(name string) slog.Handler {
	return &tee{base: t.base.WithGroup(name), ship: t.ship.WithGroup(name), s: t.s}
}

// agentLines receives one formatted record per Write from the text handler.
type agentLines struct{ s *Shipper }

func (a *agentLines) Write(b []byte) (int, error) {
	line := string(bytes.TrimRight(b, "\n"))
	level, ok := lineLevel(line)
	if !ok {
		level = Info
	}
	a.s.Add("agent", level, line)
	return len(b), nil
}
