package broadcast

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/smtp"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The real providers. Each reads its channel's settings and secrets from Creds at send time; endpoints and modes
// that belong to the deployment rather than to the channel come from the environment (see cmd/broadcast).

var httpClient = &http.Client{Timeout: 20 * time.Second}

// SMTP sends email through a relay: STARTTLS on any port but 465, implicit TLS on 465. Accepted by the relay counts
// as delivered (SMTP has no receipts; bounces come back to the sender's mailbox).
type SMTP struct {
	// Plain allows a relay without TLS (a local relay only; refused in production).
	Plain bool
}

func (SMTP) Name() string { return "smtp" }

func (p SMTP) Send(ctx context.Context, cr Creds, m Message) (Result, error) {
	host, port := cr.Config["smtp_host"], cr.Config["smtp_port"]
	password, err := cr.Secret("smtp_password")
	if err != nil {
		return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "smtp_password: " + err.Error()}
	}
	from := cr.Config["from_address"]
	addr := net.JoinHostPort(host, port)
	d := net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	tlsConf := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if port == "465" {
		conn, err = tls.DialWithDialer(&d, "tcp", addr, tlsConf)
	} else {
		conn, err = d.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return Result{}, &SendError{Reason: "mailbox_full", Retryable: true, Detail: "the mail server cannot be reached"}
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		conn.Close()
		return Result{}, &SendError{Reason: "mailbox_full", Retryable: true, Detail: "the mail server did not answer"}
	}
	defer c.Close()
	if port != "465" {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(tlsConf); err != nil {
				return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "STARTTLS failed"}
			}
		} else if !p.Plain {
			return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "the mail server offers no STARTTLS"}
		}
	}
	if user := cr.Config["smtp_username"]; user != "" {
		if err := c.Auth(smtp.PlainAuth("", user, password, host)); err != nil {
			return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "the mail server refused the credentials"}
		}
	}
	if err := c.Mail(from); err != nil {
		return Result{}, smtpError(err)
	}
	if err := c.Rcpt(m.To); err != nil {
		return Result{}, smtpError(err)
	}
	w, err := c.Data()
	if err != nil {
		return Result{}, smtpError(err)
	}
	id := fmt.Sprintf("<%s@%s>", strings.ReplaceAll(m.Key, "|", "."), domainOf(from))
	if m.Test {
		id = fmt.Sprintf("<test.%d@%s>", time.Now().UnixNano(), domainOf(from))
	}
	if _, err := w.Write(emailMessage(cr.Config, m, id)); err != nil {
		return Result{}, smtpError(err)
	}
	if err := w.Close(); err != nil {
		return Result{}, smtpError(err)
	}
	_ = c.Quit()
	return Result{Ref: id, Delivered: true, Detail: "accepted by the mail server"}, nil
}

func domainOf(addr string) string {
	_, d, _ := strings.Cut(addr, "@")
	if d == "" {
		return "localhost"
	}
	return d
}

func smtpError(err error) error {
	msg := err.Error()
	switch {
	case strings.HasPrefix(msg, "550"), strings.HasPrefix(msg, "551"), strings.HasPrefix(msg, "553"):
		return &SendError{Reason: "mailbox_not_found", Retryable: false, Detail: firstLine(msg)}
	case strings.HasPrefix(msg, "552"), strings.HasPrefix(msg, "452"):
		return &SendError{Reason: "mailbox_full", Retryable: true, Detail: firstLine(msg)}
	case strings.HasPrefix(msg, "554"):
		return &SendError{Reason: "spam_blocked", Retryable: false, Detail: firstLine(msg)}
	}
	return &SendError{Reason: "mailbox_full", Retryable: true, Detail: firstLine(msg)}
}

func firstLine(s string) string {
	l, _, _ := strings.Cut(s, "\n")
	if len(l) > 200 {
		l = l[:200]
	}
	return l
}

func emailMessage(cfg map[string]string, m Message, id string) []byte {
	var b bytes.Buffer
	h := func(k, v string) { b.WriteString(k + ": " + v + "\r\n") }
	from := cfg["from_address"]
	if n := cfg["from_name"]; n != "" {
		from = mime.QEncoding.Encode("utf-8", n) + " <" + from + ">"
	}
	h("From", from)
	h("To", m.To)
	if r := cfg["reply_to"]; r != "" {
		h("Reply-To", r)
	}
	h("Subject", mime.QEncoding.Encode("utf-8", m.Subject))
	h("Message-ID", id)
	h("Date", time.Now().UTC().Format(time.RFC1123Z))
	h("MIME-Version", "1.0")
	h("Content-Type", `text/plain; charset="utf-8"`)
	h("Content-Transfer-Encoding", "8bit")
	b.WriteString("\r\n")
	// net/smtp's writer escapes lines that start with a dot.
	b.WriteString(strings.ReplaceAll(strings.ReplaceAll(m.Body, "\r\n", "\n"), "\n", "\r\n") + "\r\n")
	return b.Bytes()
}

// WhatsAppCloud sends template messages through the WhatsApp Business Cloud API, submits templates for approval and
// asks for the decision. Receipts and replies come to /v1/webhooks/whatsapp.
type WhatsAppCloud struct {
	// API is the Graph API base, such as https://graph.facebook.com/v21.0.
	API string
}

func (WhatsAppCloud) Name() string { return "whatsapp_cloud" }

func (p WhatsAppCloud) call(ctx context.Context, cr Creds, method, path string, body any) (map[string]any, error) {
	token, err := cr.Secret("access_token")
	if err != nil {
		return nil, &SendError{Reason: "provider_auth", Retryable: true, Detail: "access_token: " + err.Error()}
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(p.API, "/")+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, &SendError{Reason: "undeliverable", Retryable: true, Detail: "WhatsApp cannot be reached"}
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out)
	if res.StatusCode >= 300 {
		code := 0
		msg := res.Status
		if e, ok := out["error"].(map[string]any); ok {
			if c, ok := e["code"].(float64); ok {
				code = int(c)
			}
			if m, ok := e["message"].(string); ok {
				msg = m
			}
		}
		reason := waReason(code)
		if res.StatusCode == 401 {
			reason = "provider_auth"
		}
		return nil, &SendError{Reason: reason, Retryable: retryableReason(reason) || res.StatusCode >= 500, Detail: firstLine(msg)}
	}
	return out, nil
}

func (p WhatsAppCloud) Send(ctx context.Context, cr Creds, m Message) (Result, error) {
	to := strings.TrimPrefix(m.To, "+")
	msg := map[string]any{"messaging_product": "whatsapp", "to": to, "type": "template"}
	switch {
	case m.Test && m.Template == "":
		// Every WhatsApp Business account has Meta's sample template.
		msg["template"] = map[string]any{"name": "hello_world", "language": map[string]string{"code": "en_US"}}
	case m.Template == "":
		return Result{}, &SendError{Reason: "undeliverable", Retryable: false, Detail: "WhatsApp needs an approved template"}
	default:
		params := []map[string]string{}
		for _, x := range m.Params {
			params = append(params, map[string]string{"type": "text", "parameter_name": x.Name, "text": x.Value})
		}
		tpl := map[string]any{"name": m.Template, "language": map[string]string{"code": m.Language}}
		if len(params) > 0 {
			tpl["components"] = []map[string]any{{"type": "body", "parameters": params}}
		}
		msg["template"] = tpl
	}
	out, err := p.call(ctx, cr, "POST", "/"+url.PathEscape(cr.Config["phone_number_id"])+"/messages", msg)
	if err != nil {
		return Result{}, err
	}
	ref := ""
	if ms, ok := out["messages"].([]any); ok && len(ms) > 0 {
		if x, ok := ms[0].(map[string]any); ok {
			ref, _ = x["id"].(string)
		}
	}
	return Result{Ref: ref, Detail: "accepted by WhatsApp"}, nil
}

func (p WhatsAppCloud) SubmitTemplate(ctx context.Context, cr Creds, name, language, body string, params []string) (string, error) {
	examples := []map[string]string{}
	for _, n := range params {
		examples = append(examples, map[string]string{"param_name": n, "example": n})
	}
	comp := map[string]any{"type": "BODY", "text": body}
	if len(examples) > 0 {
		comp["example"] = map[string]any{"body_text_named_params": examples}
	}
	out, err := p.call(ctx, cr, "POST", "/"+url.PathEscape(cr.Config["business_account_id"])+"/message_templates", map[string]any{
		"name": name, "language": language, "category": "UTILITY", "parameter_format": "NAMED", "components": []any{comp}})
	if err != nil {
		return "", err
	}
	id, _ := out["id"].(string)
	if id == "" {
		return "", errors.New("WhatsApp gave no template id")
	}
	return id, nil
}

func (p WhatsAppCloud) TemplateStatus(ctx context.Context, cr Creds, ref string) (string, string, error) {
	out, err := p.call(ctx, cr, "GET", "/"+url.PathEscape(ref)+"?fields=status,rejected_reason", nil)
	if err != nil {
		return "", "", err
	}
	status, _ := out["status"].(string)
	reason, _ := out["rejected_reason"].(string)
	switch strings.ToUpper(status) {
	case "APPROVED":
		return "approved", "", nil
	case "REJECTED":
		return "rejected", strings.ToLower(reason), nil
	}
	return "pending", "", nil
}

// SMSGateway sends SMS through a Twilio-style HTTP API: a form POST of To, From and Body to URL, with basic
// authentication (Account, the channel's api_key) or, without an account, the api_key as a bearer token. Status
// callbacks come to /v1/webhooks/sms.
type SMSGateway struct {
	URL      string
	Account  string
	Callback string
}

func (SMSGateway) Name() string { return "sms_http" }

func (p SMSGateway) Send(ctx context.Context, cr Creds, m Message) (Result, error) {
	key, err := cr.Secret("api_key")
	if err != nil {
		return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "api_key: " + err.Error()}
	}
	form := url.Values{"To": {m.To}, "From": {cr.Config["sender_id"]}, "Body": {m.Body}}
	if p.Callback != "" && !m.Test {
		form.Set("StatusCallback", p.Callback)
	}
	req, err := http.NewRequestWithContext(ctx, "POST", p.URL, strings.NewReader(form.Encode()))
	if err != nil {
		return Result{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if p.Account != "" {
		req.SetBasicAuth(p.Account, key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return Result{}, &SendError{Reason: "unreachable", Retryable: true, Detail: "the SMS gateway cannot be reached"}
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out)
	if res.StatusCode >= 300 {
		code := ""
		if c, ok := out["code"].(float64); ok {
			code = strconv.Itoa(int(c))
		}
		reason := smsReason(code)
		if res.StatusCode == 401 || res.StatusCode == 403 {
			reason = "provider_auth"
		}
		msg, _ := out["message"].(string)
		return Result{}, &SendError{Reason: reason, Retryable: retryableReason(reason) || res.StatusCode >= 500, Detail: firstLine(firstNonEmpty(msg, res.Status))}
	}
	sid, _ := out["sid"].(string)
	return Result{Ref: sid, Detail: "accepted by the SMS gateway"}, nil
}

// TelegramBot sends through the Telegram Bot API. A bot can write to a person only after they started it, by
// their numeric chat id (an @username reaches public channels and groups). Telegram reports no delivery or reads:
// accepted counts as delivered. Replies come to /v1/webhooks/telegram.
type TelegramBot struct {
	API string
}

func (TelegramBot) Name() string { return "telegram_bot" }

func (p TelegramBot) Send(ctx context.Context, cr Creds, m Message) (Result, error) {
	token, err := cr.Secret("bot_token")
	if err != nil {
		return Result{}, &SendError{Reason: "provider_auth", Retryable: true, Detail: "bot_token: " + err.Error()}
	}
	b, _ := json.Marshal(map[string]any{"chat_id": m.To, "text": m.Body})
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(p.API, "/")+"/bot"+token+"/sendMessage", bytes.NewReader(b))
	if err != nil {
		return Result{}, errors.New("bad Telegram request")
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := httpClient.Do(req)
	if err != nil {
		// The URL holds the token: never pass the client's error (which quotes it) on.
		return Result{}, &SendError{Reason: "chat_not_found", Retryable: true, Detail: "Telegram cannot be reached"}
	}
	defer res.Body.Close()
	var out struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
		Result      struct {
			MessageID int64 `json:"message_id"`
		} `json:"result"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out)
	if !out.OK {
		reason, retry := "chat_not_found", false
		switch {
		case res.StatusCode == 401:
			reason, retry = "provider_auth", true
		case res.StatusCode == 403:
			reason = "bot_blocked"
		case res.StatusCode == 429 || res.StatusCode >= 500:
			reason, retry = "rate_limited", true
		}
		return Result{}, &SendError{Reason: reason, Retryable: retry, Detail: firstLine(out.Description)}
	}
	return Result{Ref: fmt.Sprintf("tg-%s-%d", m.To, out.Result.MessageID), Delivered: true, Detail: "accepted by Telegram"}, nil
}
