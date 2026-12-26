package watchdog

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

// Message is one text for people. Kind is alert, recovered, daily or test.
type Message struct {
	Kind  string    `json:"kind"`
	Site  string    `json:"site"`
	Title string    `json:"title"`
	Text  string    `json:"text"`
	At    time.Time `json:"at"`
}

func (c *Config) send(ctx context.Context, n NotifyConfig, m Message) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	switch n.Kind {
	case "telegram":
		text := []rune(m.Title + "\n\n" + m.Text)
		if len(text) > 4000 {
			text = append(text[:4000], '…')
		}
		// The bot's token is part of the address; bare keeps it out of the error.
		return c.post(ctx, n.URL+"/bot"+n.Token+"/sendMessage", "", map[string]any{"chat_id": n.ChatID, "text": string(text)})
	case "webhook":
		out := m
		out.Text = m.Title + "\n\n" + m.Text
		return c.post(ctx, n.URL, n.Token, out)
	case "email":
		return c.mail(ctx, n, m)
	}
	return errors.New("unknown kind " + n.Kind)
}

func (c *Config) post(ctx context.Context, address, token string, body any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, bytes.NewReader(b))
	if err != nil {
		return bare(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := c.client.Do(req)
	if err != nil {
		return bare(err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		var e struct {
			Description string `json:"description"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&e)
		return errors.New(strings.TrimSpace(fmt.Sprintf("HTTP %d %s", res.StatusCode, e.Description)))
	}
	return nil
}

func (c *Config) mail(ctx context.Context, n NotifyConfig, m Message) error {
	addr := net.JoinHostPort(n.Host, strconv.Itoa(n.Port))
	conf := c.client.Transport.(*http.Transport).TLSClientConfig.Clone()
	conf.ServerName = n.Host
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	if t, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(t)
	}
	if n.Port == 465 {
		conn = tls.Client(conn, conf)
	}
	s, err := smtp.NewClient(conn, n.Host)
	if err != nil {
		return err
	}
	defer s.Close()
	if n.Port != 465 && !n.Plain {
		if err := s.StartTLS(conf); err != nil {
			return fmt.Errorf("STARTTLS: %w", err)
		}
	}
	if n.Password != "" {
		if err := s.Auth(smtp.PlainAuth("", n.Username, n.Password, n.Host)); err != nil {
			return fmt.Errorf("sign-in: %w", err)
		}
	}
	if err := s.Mail(n.From); err != nil {
		return err
	}
	accepted, refused := 0, error(nil)
	for _, to := range n.To {
		if err := s.Rcpt(to); err != nil {
			slog.Warn("recipient refused", "notify", n.ID, "err", err)
			refused = err
			continue
		}
		accepted++
	}
	if accepted == 0 {
		return refused
	}
	w, err := s.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write(mailBody(n, m)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	_ = s.Quit()
	return nil
}

func mailBody(n NotifyConfig, m Message) []byte {
	id := make([]byte, 12)
	_, _ = rand.Read(id)
	var b bytes.Buffer
	domain := n.From[strings.LastIndexByte(n.From, '@')+1:]
	fmt.Fprintf(&b, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\n", n.From, strings.Join(n.To, ", "),
		mime.QEncoding.Encode("utf-8", m.Title), m.At.Format(time.RFC1123Z), hex.EncodeToString(id), domain)
	b.WriteString("Auto-Submitted: auto-generated\r\nMIME-Version: 1.0\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n")
	q := quotedprintable.NewWriter(&b)
	_, _ = q.Write([]byte(m.Text + "\n"))
	_ = q.Close()
	return b.Bytes()
}
