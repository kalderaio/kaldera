package access

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func testCert(t *testing.T, ca ssh.Signer, serial uint64, keyID string) *ssh.Certificate {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	k, _ := ssh.NewPublicKey(pub)
	c := &ssh.Certificate{Key: k, Serial: serial, CertType: ssh.UserCert, KeyId: keyID, ValidPrincipals: []string{Principal},
		ValidAfter: uint64(time.Now().Add(-time.Minute).Unix()), ValidBefore: uint64(time.Now().Add(time.Hour).Unix())}
	if err := c.SignCert(rand.Reader, ca); err != nil {
		t.Fatal(err)
	}
	return c
}

func testCA(t *testing.T) ssh.Signer {
	t.Helper()
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	s, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestKRLLayout(t *testing.T) {
	empty := BuildKRL(nil, 0, 0, "")
	if !bytes.HasPrefix(empty, []byte("SSHKRL\n\x00")) || binary.BigEndian.Uint32(empty[8:]) != 1 || len(empty) != 8+4+8+8+8+4+4 {
		t.Fatalf("empty KRL: %x", empty)
	}
	a := BuildKRL([]Revocation{{Serial: 9, KeyID: "b"}, {Serial: 3, KeyID: "a"}, {Serial: 9, KeyID: "b"}}, 5, 5, "x")
	b := BuildKRL([]Revocation{{Serial: 3, KeyID: "a"}, {Serial: 9, KeyID: "b"}}, 5, 5, "x")
	if !bytes.Equal(a, b) {
		t.Fatal("same revocations in another order gave other bytes")
	}
	if bytes.Equal(BuildKRL([]Revocation{{Serial: 3}}, 5, 5, "x"), b) {
		t.Fatal("different revocations gave the same bytes")
	}
}

// ssh-keygen -Q, OpenSSH's own KRL reader, must agree on which certificates are revoked.
func TestKRLAgreesWithSSHKeygen(t *testing.T) {
	keygen, err := exec.LookPath("ssh-keygen")
	if err != nil {
		t.Skip("ssh-keygen not installed")
	}
	ca := testCA(t)
	dir := t.TempDir()
	certs := map[string]*ssh.Certificate{
		"by-serial":   testCert(t, ca, 0xc73f26d2340276aa, "ops@example.org ag-1"),
		"by-key-id":   testCert(t, ca, 77, "ops@example.org ag-2"),
		"not-revoked": testCert(t, ca, 78, "ops@example.org ag-3"),
		"zero-serial": testCert(t, ca, 0, "ops@example.org ag-4"),
	}
	krl := BuildKRL([]Revocation{{Serial: 0xc73f26d2340276aa}, {KeyID: "ops@example.org ag-2"}, {Serial: 0, KeyID: "ops@example.org ag-4"}},
		1, uint64(time.Now().Unix()), "test")
	krlPath := filepath.Join(dir, "revoked")
	if err := os.WriteFile(krlPath, krl, 0o600); err != nil {
		t.Fatal(err)
	}
	for name, c := range certs {
		p := filepath.Join(dir, name+"-cert.pub")
		if err := os.WriteFile(p, ssh.MarshalAuthorizedKey(c), 0o600); err != nil {
			t.Fatal(err)
		}
		out, err := exec.Command(keygen, "-Q", "-f", krlPath, p).CombinedOutput()
		revoked := strings.Contains(string(out), "REVOKED")
		if want := name != "not-revoked"; revoked != want || (err == nil) == want {
			t.Errorf("%s: ssh-keygen says %q (err %v); want revoked=%v", name, out, err, want)
		}
	}
	// The listing names what was written.
	out, err := exec.Command(keygen, "-Q", "-l", "-f", krlPath).CombinedOutput()
	if err != nil {
		t.Fatalf("ssh-keygen -Q -l: %v: %s", err, out)
	}
	for _, want := range []string{"ops@example.org ag-2", "ops@example.org ag-4"} {
		if !strings.Contains(string(out), want) {
			t.Errorf("listing lacks %q:\n%s", want, out)
		}
	}
	empty := filepath.Join(dir, "empty")
	os.WriteFile(empty, BuildKRL(nil, 0, 0, ""), 0o600)
	if out, err := exec.Command(keygen, "-Q", "-f", empty, filepath.Join(dir, "not-revoked-cert.pub")).CombinedOutput(); err != nil {
		t.Errorf("empty KRL: %v: %s", err, out)
	}
}
