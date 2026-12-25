package broadcast

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func creds(config map[string]string, secrets map[string]string) Creds {
	return Creds{Config: config, Secret: func(n string) (string, error) {
		if v, ok := secrets[n]; ok {
			return v, nil
		}
		return "", &SendError{Reason: "provider_auth"}
	}}
}

// fakeSMTP is a relay without TLS that answers rcptCode for every recipient and keeps the message.
func fakeSMTP(t *testing.T, rcptCode string) (string, *string) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	var mu sync.Mutex
	got := new(string)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				w := func(s string) { c.Write([]byte(s + "\r\n")) }
				w("220 fake ESMTP")
				data := false
				var body strings.Builder
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					if data {
						if line == ".\r\n" {
							data = false
							mu.Lock()
							*got = body.String()
							mu.Unlock()
							w("250 queued as 1")
							continue
						}
						body.WriteString(line)
						continue
					}
					cmd := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(cmd, "EHLO"), strings.HasPrefix(cmd, "HELO"):
						w("250-fake\r\n250 AUTH PLAIN")
					case strings.HasPrefix(cmd, "AUTH"):
						w("235 ok")
					case strings.HasPrefix(cmd, "MAIL"):
						w("250 ok")
					case strings.HasPrefix(cmd, "RCPT"):
						w(rcptCode)
					case cmd == "DATA":
						data = true
						w("354 go")
					case cmd == "QUIT":
						w("221 bye")
						return
					default:
						w("250 ok")
					}
				}
			}(conn)
		}
	}()
	return ln.Addr().String(), got
}

func TestSMTPProvider(t *testing.T) {
	addr, got := fakeSMTP(t, "250 ok")
	host, port, _ := net.SplitHostPort(addr)
	cfg := map[string]string{"smtp_host": host, "smtp_port": port, "from_address": "warnings@observatory.example.org", "from_name": "Observatorium Contoh", "reply_to": "desk@observatory.example.org"}
	m := Message{Channel: "email", To: "rina@example.org", Subject: "Status naik", Body: "Baris satu\n.\nBaris tiga", Key: "bc-1|c-1|email|1"}
	if _, err := (SMTP{}).Send(context.Background(), creds(cfg, map[string]string{"smtp_password": "pw"}), m); err == nil || asSendError(err).Reason != "provider_auth" {
		t.Fatalf("without STARTTLS and not allowed plain: %v", err)
	}
	res, err := (SMTP{Plain: true}).Send(context.Background(), creds(cfg, map[string]string{"smtp_password": "pw"}), m)
	if err != nil || !res.Delivered || !strings.Contains(res.Ref, "bc-1.c-1.email.1@observatory.example.org") {
		t.Fatalf("sent: %+v %v", res, err)
	}
	if !strings.Contains(*got, "To: rina@example.org") || !strings.Contains(*got, "Reply-To: desk@observatory.example.org") || !strings.Contains(*got, "\r\n..\r\n") {
		t.Fatalf("message: %q", *got)
	}
	addr, _ = fakeSMTP(t, "550 5.1.1 no such user")
	host, port, _ = net.SplitHostPort(addr)
	cfg["smtp_host"], cfg["smtp_port"] = host, port
	_, err = (SMTP{Plain: true}).Send(context.Background(), creds(cfg, map[string]string{"smtp_password": "pw"}), m)
	if se := asSendError(err); se.Reason != "mailbox_not_found" || se.Retryable {
		t.Fatalf("550: %+v", se)
	}
}

func TestWhatsAppCloudProvider(t *testing.T) {
	var last map[string]any
	var auth, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, path = r.Header.Get("Authorization"), r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&last)
		switch {
		case strings.HasSuffix(r.URL.Path, "/messages") && strings.HasSuffix(last["to"].(string), "000"):
			w.WriteHeader(400)
			w.Write([]byte(`{"error":{"code":131026,"message":"Message undeliverable"}}`))
		case strings.HasSuffix(r.URL.Path, "/messages"):
			w.Write([]byte(`{"messages":[{"id":"wamid.ABC"}]}`))
		case strings.HasSuffix(r.URL.Path, "/message_templates"):
			w.Write([]byte(`{"id":"tpl-77","status":"PENDING"}`))
		default:
			w.Write([]byte(`{"status":"REJECTED","rejected_reason":"PROMOTIONAL"}`))
		}
	}))
	defer srv.Close()
	p := WhatsAppCloud{API: srv.URL}
	cr := creds(map[string]string{"phone_number_id": "1092", "business_account_id": "2092"}, map[string]string{"access_token": "EAAG-secret"})
	res, err := p.Send(context.Background(), cr, Message{To: "+6281200001001", Language: "id", Template: "kal_tpl_level_id", Params: []Param{{"name", "Rina"}}})
	if err != nil || res.Ref != "wamid.ABC" || auth != "Bearer EAAG-secret" || path != "/1092/messages" {
		t.Fatalf("send: %+v %v %s %s", res, err, auth, path)
	}
	tpl := last["template"].(map[string]any)
	if last["to"] != "6281200001001" || tpl["name"] != "kal_tpl_level_id" || !strings.Contains(mustJSON(tpl), `"parameter_name":"name"`) {
		t.Fatalf("request: %v", last)
	}
	_, err = p.Send(context.Background(), cr, Message{To: "+6281200000000", Language: "id", Template: "x"})
	if se := asSendError(err); se.Reason != "not_on_whatsapp" || strings.Contains(se.Error(), "EAAG") {
		t.Fatalf("refused: %+v", se)
	}
	if _, err := p.Send(context.Background(), cr, Message{To: "+6281200001001"}); asSendError(err).Reason != "undeliverable" {
		t.Fatal("business-initiated WhatsApp needs a template")
	}
	ref, err := p.SubmitTemplate(context.Background(), cr, "kal_tpl_x_id", "id", "Halo {{name}}", []string{"name"})
	if err != nil || ref != "tpl-77" || last["parameter_format"] != "NAMED" {
		t.Fatalf("submit: %s %v %v", ref, err, last)
	}
	if st, reason, err := p.TemplateStatus(context.Background(), cr, "tpl-77"); st != "rejected" || reason != "promotional" || err != nil {
		t.Fatalf("status: %s %s %v", st, reason, err)
	}
}

func TestSMSGatewayProvider(t *testing.T) {
	var form url.Values
	var user, pass string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		form = r.PostForm
		user, pass, _ = r.BasicAuth()
		if form.Get("To") == "+6281200000000" {
			w.WriteHeader(400)
			w.Write([]byte(`{"code":21211,"message":"Invalid 'To' Phone Number"}`))
			return
		}
		w.WriteHeader(201)
		w.Write([]byte(`{"sid":"SM123","status":"queued"}`))
	}))
	defer srv.Close()
	p := SMSGateway{URL: srv.URL, Account: "AC1", Callback: "https://platform.example.org/api/broadcast/v1/webhooks/sms"}
	cr := creds(map[string]string{"sender_id": "KALDERA"}, map[string]string{"api_key": "auth-token"})
	res, err := p.Send(context.Background(), cr, Message{To: "+6281200001001", Body: "Halo"})
	if err != nil || res.Ref != "SM123" || user != "AC1" || pass != "auth-token" || form.Get("From") != "KALDERA" || form.Get("StatusCallback") == "" {
		t.Fatalf("send: %+v %v %v", res, err, form)
	}
	if _, err := p.Send(context.Background(), cr, Message{To: "+6281200000000", Body: "x"}); asSendError(err).Reason != "invalid_number" || asSendError(err).Retryable {
		t.Fatalf("invalid number: %v", err)
	}
}

func TestTelegramProvider(t *testing.T) {
	var path string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		json.Unmarshal(b, &body)
		if body["chat_id"] == "424242" {
			w.WriteHeader(403)
			w.Write([]byte(`{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}`))
			return
		}
		w.Write([]byte(`{"ok":true,"result":{"message_id":9}}`))
	}))
	defer srv.Close()
	p := TelegramBot{API: srv.URL}
	cr := creds(nil, map[string]string{"bot_token": "123:SECRET"})
	res, err := p.Send(context.Background(), cr, Message{To: "777000111", Body: "*Status*"})
	if err != nil || !res.Delivered || path != "/bot123:SECRET/sendMessage" || body["text"] != "*Status*" {
		t.Fatalf("send: %+v %v %s", res, err, path)
	}
	_, err = p.Send(context.Background(), cr, Message{To: "424242", Body: "x"})
	if se := asSendError(err); se.Reason != "bot_blocked" || strings.Contains(se.Error(), "SECRET") {
		t.Fatalf("blocked: %+v", se)
	}
	_, err = (TelegramBot{API: "http://127.0.0.1:1"}).Send(context.Background(), cr, Message{To: "1", Body: "x"})
	if strings.Contains(err.Error(), "SECRET") {
		t.Fatal("the token is never in an error")
	}
}

func TestSimulatedOutcomesAreDeterministic(t *testing.T) {
	at := time.Date(2026, 11, 2, 3, 0, 0, 0, time.UTC)
	a := simOutcome("bc-1|c-1|whatsapp|1", "whatsapp", "id", at, true, true, 1)
	b := simOutcome("bc-1|c-1|whatsapp|1", "whatsapp", "id", at, true, true, 1)
	if mustJSON(a) != mustJSON(b) || len(a) == 0 {
		t.Fatal("the same key plays the same story")
	}
	fails := 0
	for i := 0; i < 1000; i++ {
		ev := simOutcome("k|"+itoa(i)+"|email|1", "email", "en", at, false, false, 1)
		if ev[0].Kind == "failed" {
			fails++
			if !retryableReason(ev[0].Detail) && ev[0].Detail != "mailbox_not_found" && ev[0].Detail != "spam_blocked" {
				t.Fatalf("reason %s", ev[0].Detail)
			}
		}
		for j := 1; j < len(ev); j++ {
			if ev[j].At.Before(ev[j-1].At) {
				t.Fatal("events in order")
			}
		}
	}
	if fails < 30 || fails > 100 {
		t.Fatalf("about 6%% of email fails: %d in 1000", fails)
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
