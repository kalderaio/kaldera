package broadcast

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"time"
)

// Message is one message to one address, rendered for its recipient.
type Message struct {
	Channel  string
	To       string
	Language string
	Subject  string
	Body     string
	// WhatsApp sends business-initiated messages only from approved templates: Template is the template's name
	// there and Params its named body parameters.
	Template string
	Params   []Param
	// Key identifies the attempt (broadcast, contact, channel, attempt): the simulated provider's outcomes follow it.
	Key         string
	At          time.Time
	AckExpected bool
	RequestAck  bool
	Test        bool
}

type Param struct{ Name, Value string }

// Creds are a channel's settings and a way to read its secrets, only when a provider needs one.
type Creds struct {
	Config map[string]string
	Secret func(name string) (string, error)
}

// Result is what the provider said when it took the message.
type Result struct {
	// Ref is the provider's id for the message, which its receipts name.
	Ref string
	// Delivered: the provider confirms delivery at once and sends no receipts (an SMTP relay that accepted it).
	Delivered bool
	Detail    string
	// Sim are the simulated provider's events to come.
	Sim []simEvent
}

// SendError is a message the provider refused: Reason is one of the contract's failure reasons.
type SendError struct {
	Reason    string
	Retryable bool
	Detail    string
}

func (e *SendError) Error() string {
	if e.Detail != "" {
		return e.Reason + ": " + e.Detail
	}
	return e.Reason
}

// Provider delivers one channel's messages. A provider error that is not a *SendError (a timeout, a connection
// refused) fails the message as temporary.
type Provider interface {
	Name() string
	Send(ctx context.Context, creds Creds, m Message) (Result, error)
}

// TemplateReviewer submits WhatsApp templates for approval and reports the decision.
type TemplateReviewer interface {
	SubmitTemplate(ctx context.Context, creds Creds, name, language, body string, params []string) (ref string, err error)
	TemplateStatus(ctx context.Context, creds Creds, ref string) (status, reason string, err error)
}

func (s *Service) provider(channel string) Provider {
	if p, ok := s.Providers[channel]; ok && p != nil {
		return p
	}
	return Simulated{}
}

func asSendError(err error) *SendError {
	var se *SendError
	if errors.As(err, &se) {
		return se
	}
	return &SendError{Reason: transientReason[""], Retryable: true, Detail: err.Error()}
}

// transientReason is the reason a channel's message fails with when its provider cannot be reached.
var transientReason = map[string]string{"whatsapp": "undeliverable", "email": "mailbox_full", "sms": "unreachable", "telegram": "chat_not_found", "": "unreachable"}

// Simulated delivers nothing: every outcome is played from the message's key, so a demo shows delivery, failures
// with the reasons real providers give, reads, replies and acknowledgements without any message leaving.
type Simulated struct{}

func (Simulated) Name() string { return "simulated" }

func (Simulated) Send(_ context.Context, _ Creds, m Message) (Result, error) {
	ref := "sim-" + fmt.Sprintf("%08x", uint32(unit(m.Key+"ref")*0xffffffff))
	if m.Test {
		return Result{Ref: ref, Detail: "simulated: nothing was sent"}, nil
	}
	return Result{Ref: ref, Sim: simOutcome(m.Key, m.Channel, m.Language, m.At, m.AckExpected, m.RequestAck, attemptOf(m.Key))}, nil
}

var promotionalRe = regexp.MustCompile(`(?i)\b(promo|diskon|gratis|discount|free|sale)\b`)

// SubmitTemplate: the simulated WhatsApp reviews a template in about twenty seconds; promotional words are refused.
func (Simulated) SubmitTemplate(context.Context, Creds, string, string, string, []string) (string, error) {
	return "sim-template", nil
}

func (Simulated) TemplateStatus(context.Context, Creds, string) (string, string, error) {
	return "", "", nil
}

// simReview decides a simulated template review once twenty seconds have passed.
func simReview(v *Variant, now time.Time) (status, reason string, done bool) {
	if v.WASubmittedAt == nil || now.Sub(*v.WASubmittedAt) < 20*time.Second {
		return "", "", false
	}
	if promotionalRe.MatchString(v.WhatsAppBody) {
		return "rejected", "promotional", true
	}
	return "approved", "", true
}

func attemptOf(key string) int {
	var n int
	for i := len(key) - 1; i >= 0; i-- {
		if key[i] == '|' {
			fmt.Sscanf(key[i+1:], "%d", &n)
			break
		}
	}
	return max(n, 1)
}

// unit is FNV-1a scaled to [0, 1).
func unit(key string) float64 {
	h := uint32(0x811c9dc5)
	for i := 0; i < len(key); i++ {
		h ^= uint32(key[i])
		h *= 0x01000193
	}
	return float64(h) / 0x100000000
}

type failure struct {
	code      string
	retryable bool
}

var failures = map[string][]failure{
	"whatsapp": {{"not_on_whatsapp", false}, {"undeliverable", true}, {"rate_limited", true}},
	"email":    {{"mailbox_not_found", false}, {"mailbox_full", true}, {"spam_blocked", false}},
	"sms":      {{"unreachable", true}, {"invalid_number", false}, {"carrier_rejected", true}},
	"telegram": {{"bot_blocked", false}, {"chat_not_found", false}},
}

func retryableReason(code string) bool {
	for _, fs := range failures {
		for _, f := range fs {
			if f.code == code {
				return f.retryable
			}
		}
	}
	return code == "provider_auth" || code == "unreachable"
}

var (
	failRate = map[string]float64{"whatsapp": 0.08, "email": 0.06, "sms": 0.07, "telegram": 0.1}
	readRate = map[string]float64{"whatsapp": 0.78, "email": 0.46, "sms": 0, "telegram": 0.64}
	ackText  = map[string][]string{"id": {"Diterima, dimengerti.", "Siap, diterima. Terima kasih.", "Ok diterima", "1"}, "en": {"Received and understood.", "Copy, received.", "Received"}}
	question = map[string][]string{
		"id": {"Apakah jalur evakuasi lewat jembatan masih bisa dilalui?", "Mohon info titik kumpul terdekat untuk warga dusun kami.", "Apakah sekolah besok tetap masuk?"},
		"en": {"Is the road through the bridge still open?", "Could you send the map of the assembly points?"},
	}
)

func pick(list []string, key string) string { return list[int(unit(key+"txt")*float64(len(list)))] }

func ms(n float64) time.Duration { return time.Duration(n) * time.Millisecond }

// simOutcome is what a simulated message sent at `at` does: it fails with a provider's reason, or is delivered and
// perhaps read; agency staff asked to acknowledge often do; now and then someone asks a question or replies STOP.
func simOutcome(key, channel, language string, at time.Time, ackExpected, requestAck bool, attempt int) []simEvent {
	if language != "en" {
		language = "id"
	}
	p := failRate[channel]
	if attempt > 1 {
		p *= 0.35
	}
	if unit(key+"f") < p {
		list := failures[channel]
		r := list[int(unit(key+"r")*float64(len(list)))]
		return []simEvent{{At: at.Add(2*time.Second + ms(unit(key+"t")*20_000)), Kind: "failed", Detail: r.code}}
	}
	delivered := at.Add(1500*time.Millisecond + ms(unit(key+"d")*20_000))
	out := []simEvent{{At: delivered, Kind: "delivered"}}
	var seen *time.Time
	if unit(key+"o") < readRate[channel] {
		r := delivered.Add(15*time.Second + ms(unit(key+"w")*480_000))
		out = append(out, simEvent{At: r, Kind: "read"})
		seen = &r
	} else if channel == "sms" {
		seen = &delivered
	}
	if requestAck && ackExpected && seen != nil && unit(key+"a") < 0.62 {
		out = append(out, simEvent{At: seen.Add(30*time.Second + ms(unit(key+"b")*600_000)), Kind: "reply", Detail: pick(ackText[language], key)})
	}
	if channel != "email" && unit(key+"q") < 0.05 {
		out = append(out, simEvent{At: delivered.Add(time.Minute + ms(unit(key+"qt")*900_000)), Kind: "reply", Detail: pick(question[language], key)})
	}
	if (channel == "sms" || channel == "whatsapp") && unit(key+"s") < 0.015 {
		out = append(out, simEvent{At: delivered.Add(2*time.Minute + ms(unit(key+"st")*600_000)), Kind: "reply", Detail: "STOP"})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}
