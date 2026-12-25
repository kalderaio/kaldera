package iam

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"
	"github.com/go-webauthn/webauthn/webauthn"
)

const testRPID, testOrigin = "console.test", "https://console.test"

// virtualAuthenticator is a software passkey: one P-256 credential, "none" attestation, as a browser would return
// its responses (PublicKeyCredential.toJSON()).
type virtualAuthenticator struct {
	t      *testing.T
	key    *ecdsa.PrivateKey
	id     []byte
	user   []byte
	count  uint32
	origin string
	backup bool
}

func newVirtualAuthenticator(t *testing.T) *virtualAuthenticator {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	return &virtualAuthenticator{t: t, key: k, id: id, origin: testOrigin}
}

var b64u = base64.RawURLEncoding

func (v *virtualAuthenticator) authData(rpID string, attested bool) []byte {
	h := sha256.Sum256([]byte(rpID))
	flags := byte(0x01 | 0x04) // user present, user verified
	if v.backup {
		flags |= 0x08 | 0x10
	}
	if attested {
		flags |= 0x40
	}
	out := append(h[:], flags)
	out = binary.BigEndian.AppendUint32(out, v.count)
	if attested {
		out = append(out, make([]byte, 16)...) // AAGUID
		out = binary.BigEndian.AppendUint16(out, uint16(len(v.id)))
		out = append(out, v.id...)
		pub, err := webauthncbor.Marshal(webauthncose.EC2PublicKeyData{
			PublicKeyData: webauthncose.PublicKeyData{KeyType: 2, Algorithm: -7},
			Curve:         1,
			XCoord:        v.key.PublicKey.X.FillBytes(make([]byte, 32)),
			YCoord:        v.key.PublicKey.Y.FillBytes(make([]byte, 32)),
		})
		if err != nil {
			v.t.Fatal(err)
		}
		out = append(out, pub...)
	}
	return out
}

func (v *virtualAuthenticator) clientData(typ string, challenge []byte) []byte {
	b, _ := json.Marshal(map[string]any{"type": typ, "challenge": b64u.EncodeToString(challenge), "origin": v.origin, "crossOrigin": false})
	return b
}

// create answers navigator.credentials.create.
func (v *virtualAuthenticator) create(opts *protocol.CredentialCreation) []byte {
	switch id := opts.Response.User.ID.(type) {
	case protocol.URLEncodedBase64:
		v.user = id
	case string:
		u, err := b64u.DecodeString(id)
		if err != nil {
			v.t.Fatal(err)
		}
		v.user = u
	default:
		v.t.Fatalf("user id %T", id)
	}
	att, err := webauthncbor.Marshal(map[string]any{"fmt": "none", "attStmt": map[string]any{}, "authData": v.authData(opts.Response.RelyingParty.ID, true)})
	if err != nil {
		v.t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{
		"id": b64u.EncodeToString(v.id), "rawId": b64u.EncodeToString(v.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64u.EncodeToString(v.clientData("webauthn.create", opts.Response.Challenge)),
			"attestationObject": b64u.EncodeToString(att),
			"transports":        []string{"internal"},
		},
	})
	return b
}

// get answers navigator.credentials.get.
func (v *virtualAuthenticator) get(opts *protocol.CredentialAssertion) []byte {
	v.count++
	ad := v.authData(opts.Response.RelyingPartyID, false)
	cd := v.clientData("webauthn.get", opts.Response.Challenge)
	sum := sha256.Sum256(cd)
	digest := sha256.Sum256(append(append([]byte{}, ad...), sum[:]...))
	sig, err := ecdsa.SignASN1(rand.Reader, v.key, digest[:])
	if err != nil {
		v.t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{
		"id": b64u.EncodeToString(v.id), "rawId": b64u.EncodeToString(v.id), "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    b64u.EncodeToString(cd),
			"authenticatorData": b64u.EncodeToString(ad),
			"signature":         b64u.EncodeToString(sig),
			"userHandle":        b64u.EncodeToString(v.user),
		},
	})
	return b
}

func testMFAService(t *testing.T) *Service {
	t.Helper()
	s := &Service{now: nowFunc(), limits: newLimiter()}
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	if err := s.ConfigureMFA(MFAConfig{Key: key, RPID: testRPID, Origins: []string{testOrigin}}); err != nil {
		t.Fatal(err)
	}
	return s
}

// register and log in run the ceremonies as IAM does, minus the database.
func register(t *testing.T, s *Service, u waUser, v *virtualAuthenticator) webauthn.Credential {
	t.Helper()
	opts, sess, err := s.mfa.wa.BeginRegistration(u, webauthn.WithExclusions(webauthn.Credentials(u.creds).CredentialDescriptors()))
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(v.create(opts))
	if err != nil {
		t.Fatal(err)
	}
	cred, err := s.mfa.wa.CreateCredential(u, *roundTrip(t, sess), parsed)
	if err != nil {
		t.Fatalf("registration refused: %v", err)
	}
	return *cred
}

func login(s *Service, u waUser, v *virtualAuthenticator, tamper func(*protocol.CredentialAssertion)) (*webauthn.Credential, error) {
	opts, sess, err := s.mfa.wa.BeginLogin(u, webauthn.WithUserVerification(protocol.VerificationPreferred))
	if err != nil {
		return nil, err
	}
	if tamper != nil {
		tamper(opts)
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(v.get(opts))
	if err != nil {
		return nil, err
	}
	return s.mfa.wa.ValidateLogin(u, *sess, parsed)
}

// roundTrip stores session data as IAM does (JSON in mfa_challenges) and reads it back.
func roundTrip(t *testing.T, sess *webauthn.SessionData) *webauthn.SessionData {
	b, err := json.Marshal(sess)
	if err != nil {
		t.Fatal(err)
	}
	var out webauthn.SessionData
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return &out
}

func TestPasskeyWithVirtualAuthenticator(t *testing.T) {
	s := testMFAService(t)
	u := waUser{a: account{id: 42, email: "analyst@x.test"}, name: "Analyst"}
	if got := binary.BigEndian.Uint64(u.WebAuthnID()); got != 42 {
		t.Fatalf("user handle %d: it must be the row id, never the email", got)
	}
	v := newVirtualAuthenticator(t)
	cred := register(t, s, u, v)
	u.creds = []webauthn.Credential{cred}

	// The stored form (JSONB) must survive a round trip.
	raw, _ := json.Marshal(cred)
	var stored webauthn.Credential
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	u.creds = []webauthn.Credential{stored}

	got, err := login(s, u, v, nil)
	if err != nil {
		t.Fatalf("assertion refused: %v", err)
	}
	if got.Authenticator.SignCount != 1 || got.Authenticator.CloneWarning {
		t.Fatalf("counter %d clone %v", got.Authenticator.SignCount, got.Authenticator.CloneWarning)
	}
	u.creds = []webauthn.Credential{*got}

	t.Run("another origin is refused", func(t *testing.T) {
		phish := *v
		phish.origin = "https://console.test.evil.example"
		if _, err := login(s, u, &phish, nil); err == nil {
			t.Fatal("an assertion made for another origin was accepted")
		}
	})
	t.Run("a different challenge is refused", func(t *testing.T) {
		if _, err := login(s, u, v, func(o *protocol.CredentialAssertion) {
			o.Response.Challenge = []byte("replayed-challenge-0123456789abc")
		}); err == nil {
			t.Fatal("an assertion over another challenge was accepted")
		}
	})
	t.Run("a counter going backwards warns of a clone", func(t *testing.T) {
		clone := *v
		clone.count = 0
		c, err := login(s, u, &clone, nil)
		if err == nil && (c == nil || !c.Authenticator.CloneWarning) {
			t.Fatal("a cloned authenticator was not flagged")
		}
	})
	t.Run("an unknown key is refused", func(t *testing.T) {
		other := newVirtualAuthenticator(t)
		other.user = v.user
		if _, err := login(s, u, other, nil); err == nil {
			t.Fatal("an unregistered key was accepted")
		}
	})
	t.Run("the same authenticator cannot register twice", func(t *testing.T) {
		opts, _, err := s.mfa.wa.BeginRegistration(u, webauthn.WithExclusions(webauthn.Credentials(u.creds).CredentialDescriptors()))
		if err != nil {
			t.Fatal(err)
		}
		if len(opts.Response.CredentialExcludeList) != 1 {
			t.Fatalf("exclude list %v", opts.Response.CredentialExcludeList)
		}
	})
}

func TestSyncedPasskeyIsMarked(t *testing.T) {
	s := testMFAService(t)
	u := waUser{a: account{id: 7, email: "a@x.test"}}
	v := newVirtualAuthenticator(t)
	v.backup = true
	if c := register(t, s, u, v); !c.Flags.BackupEligible {
		t.Fatal("a synced passkey is not marked backup-eligible")
	}
}

func TestPasskeysNeedOrigins(t *testing.T) {
	s := &Service{}
	if err := s.ConfigureMFA(MFAConfig{Key: make([]byte, 32), RPID: testRPID}); err == nil {
		t.Fatal("passkeys configured without the console's origins")
	}
	if err := s.ConfigureMFA(MFAConfig{Key: make([]byte, 16)}); err == nil {
		t.Fatal("a short MFA key was accepted")
	}
	if err := s.ConfigureMFA(MFAConfig{Key: make([]byte, 32)}); err != nil || s.mfa.wa != nil {
		t.Fatalf("TOTP only: %v", err)
	}
	if got := s.enrollable(); len(got) != 1 || got[0] != MethodTOTP {
		t.Fatalf("enrollable without passkeys: %v", got)
	}
}
