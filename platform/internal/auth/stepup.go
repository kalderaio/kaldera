package auth

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// StepUpMaxAge is how recent a person's second factor must be for a critical action.
const StepUpMaxAge = 10 * time.Minute

// AMRMFA is the amr value IAM adds after a second factor.
const AMRMFA = "mfa"

// StepUpCode is the error code of a refusal for want of a recent second factor.
const StepUpCode = "mfa_required"

// RecentMFA reports whether t may take a critical action at now: a person's token needs a second factor within
// maxAge. Service, device and static tokens are not people signing in and pass. A delegated token never does:
// critical actions stay with the person.
func (t Token) RecentMFA(now time.Time, maxAge time.Duration) bool {
	if t.Kind == signedtoken.KindDelegated {
		return false
	}
	if t.Static || (t.Kind != signedtoken.KindUser && t.Kind != signedtoken.KindExchange) {
		return true
	}
	if !slices.Contains(t.AMR, AMRMFA) || t.AuthTime.IsZero() {
		return false
	}
	age := now.Sub(t.AuthTime)
	return age >= -time.Minute && age <= maxAge
}

// RequireRecentMFA writes 403 with code mfa_required and returns false when t has no recent second factor. The
// console asks the person to confirm and retries. It is never 401, which would end the session.
func RequireRecentMFA(w http.ResponseWriter, t Token) bool {
	if t.RecentMFA(time.Now(), StepUpMaxAge) {
		return true
	}
	WriteStepUp(w)
	return false
}

// WriteStepUp writes the step-up refusal (RFC 9470's error, in a 403).
func WriteStepUp(w http.ResponseWriter) {
	age := strconv.Itoa(int(StepUpMaxAge.Seconds()))
	w.Header().Set("WWW-Authenticate", `Bearer error="insufficient_user_authentication", max_age=`+age)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusForbidden)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":   "confirm it is you with your passkey or authenticator app",
		"code":    StepUpCode,
		"max_age": int(StepUpMaxAge.Seconds()),
	})
}
