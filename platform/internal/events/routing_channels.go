package events

// Alert channels: Telegram, email, webhooks and chat webhooks. Secrets come from the secret store.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/smtp"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// TelegramAPI is the Bot API base; tests point it at a fake.
var TelegramAPI = "https://api.telegram.org"

// SecretsDir is the secret store the channels' secrets are read from (EVENTS_SECRETS_DIR).
var SecretsDir = "/var/run/secrets/events-routing"

// readSecret reads a channel's secret by name; errors name the secret, never its value.
func readSecret(name string) (string, error) {
	if !secretNameRe.MatchString(name) {
		return "", fmt.Errorf("secret %q is not a secret name", name)
	}
	b, err := os.ReadFile(filepath.Join(SecretsDir, name))
	if err != nil {
		return "", fmt.Errorf("secret %s cannot be read", name)
	}
	v := strings.TrimSpace(string(b))
	if v == "" {
		return "", fmt.Errorf("secret %s is empty", name)
	}
	return v, nil
}

// Notification is one message to send, with the transition behind it for webhooks.
type Notification struct {
	Subject    string    `json:"subject"`
	Text       string    `json:"text"`
	Transition string    `json:"transition"`
	Alert      *Alert    `json:"alert,omitempty"`
	At         time.Time `json:"at"`
}

var httpClient = &http.Client{Timeout: 15 * time.Second}

func postJSON(ctx context.Context, url string, body any) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func (c Channel) Send(ctx context.Context, n Notification) error {
	switch c.Kind {
	case "telegram":
		token, err := readSecret(c.Secret)
		if err != nil {
			return err
		}
		return redacted(postJSON(ctx, TelegramAPI+"/bot"+token+"/sendMessage",
			map[string]any{"chat_id": c.ChatID, "text": n.Text, "disable_web_page_preview": true}), token)
	case "webhook", "slack":
		url, err := readSecret(c.Secret)
		if err != nil {
			return err
		}
		if c.Kind == "slack" {
			return redacted(postJSON(ctx, url, map[string]string{"text": n.Text}), url)
		}
		return redacted(postJSON(ctx, url, n), url)
	case "email":
		return c.sendMail(ctx, n)
	}
	return fmt.Errorf("unknown channel kind %s", c.Kind)
}

func (c Channel) sendMail(ctx context.Context, n Notification) error {
	host, _, err := net.SplitHostPort(c.SMTP)
	if err != nil {
		return fmt.Errorf("smtp %q: %w", c.SMTP, err)
	}
	var auth smtp.Auth
	if c.Username != "" {
		pw, err := readSecret(c.Secret)
		if err != nil {
			return err
		}
		auth = smtp.PlainAuth("", c.Username, pw, host) // refuses to send the password without TLS (except localhost)
	}
	var msg bytes.Buffer
	fmt.Fprintf(&msg, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n",
		c.From, strings.Join(c.To, ", "), mimeHeader(n.Subject), n.At.Format(time.RFC1123Z))
	msg.WriteString(strings.ReplaceAll(n.Text, "\n", "\r\n"))
	msg.WriteString("\r\n")
	done := make(chan error, 1)
	go func() { done <- smtp.SendMail(c.SMTP, auth, c.From, c.To, msg.Bytes()) }() // STARTTLS when offered
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// redacted keeps a secret that the HTTP client put in an error (a URL holding a token) out of the error.
func redacted(err error, secret string) error {
	if err == nil || secret == "" || !strings.Contains(err.Error(), secret) {
		return err
	}
	return errors.New(strings.ReplaceAll(err.Error(), secret, "…"))
}

func base64Std(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

// mimeHeader encodes a non-ASCII subject (RFC 2047).
func mimeHeader(s string) string {
	for _, r := range s {
		if r > 127 {
			return "=?UTF-8?B?" + base64Std(s) + "?="
		}
	}
	return s
}
